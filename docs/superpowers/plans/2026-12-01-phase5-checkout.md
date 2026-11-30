# Phase 5: Cart, checkout, HitPay and reservations — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shopper can place an order that reserves corals and stock atomically and pays through HitPay's hosted checkout. Only a verified webhook marks the order paid. A worker releases expired holds and sends emails.

**Architecture:**
- `src/modules/checkout/` holds pure rules (totals, dates, terms version) and the `placeOrder` service, as one transaction of conditional updates.
- `src/modules/payments/` holds the HitPay client, signature verification and webhook processing.
- `src/modules/worker/` holds the expiry sweep and the email outbox.
- `src/modules/email/` holds templates and transports.
- The routes are thin: the webhook, order status, and the order cookie.
- A local fake HitPay drives the tests.

**Tech Stack:** Next.js 16 server actions and route handlers, Prisma 7 with raw conditional SQL, PostgreSQL advisory locks, Node crypto HMAC, tsx for the worker, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-phase5-checkout-design.md`; HitPay facts in `docs/planning/hitpay-integration-notes.md`.

## Global Constraints

- **Money:** integer cents. HitPay amounts are dollar strings with exactly two decimals (`"599.00"`). Currency is `SGD`. GST is 0 (`policies.gstRegistered` is false).
- **Prices only from the server.** The client sends ids and quantities only.
- **Unique specimens are never sold twice.**
  - Reserve with `UPDATE "Specimen" SET status='RESERVED', "reservedOrderId"=…, "reservedUntil"=… WHERE id=… AND status='AVAILABLE'`.
  - Stock is reserved with `UPDATE "InventoryItem" SET reserved = reserved + $q WHERE id=$id AND "onHand" - reserved >= $q`.
  - The existing CHECKs (`Specimen_reservation`, `InventoryItem_stock`) and the append-only movement trigger stay intact.
- **Locking order (ADR 0006, binding):**
  - every write in `placeOrder`, the webhook, expiry and refunds takes the **product share lock first** (through the stock row: `… FOR SHARE OF p`), then **stock rows in ascending id order**, then unique pieces in ascending id order, then inserts;
  - product and size state is read after locking;
  - system writers must succeed on archived sizes and archived products (staff-only refusals don't apply to them) and must never go through `lockItem`'s staff checks.
- The hold lasts 15 minutes (`HOLD_MINUTES`, default 15, validated in `src/env.ts`; tests may set 1).
- **Only the verified webhook marks an order paid.** The signature is hex HMAC-SHA256 over the raw body bytes with `HITPAY_WEBHOOK_SALT`, in the `Hitpay-Signature` header, compared in constant time.
- **Secrets:** `HITPAY_API_KEY`, `HITPAY_WEBHOOK_SALT` and `RESEND_API_KEY` are server-only env vars, validated in `src/env.ts`, never in client code or logs. `check:security` must still pass. HitPay calls use `HITPAY_API_BASE` (default `https://api.sandbox.hit-pay.com`).
- Every state change writes `OrderStatusHistory`, and stock changes write `InventoryMovement`. `ActorType` is CUSTOMER, WEBHOOK, SYSTEM or USER.
- **Look:** the approved checkout and the Held-for-you motion with its reduced-motion fallback; copy is plain and in sentence case. Any visible change is added to `docs/design-issues-for-review.md`.
- Public endpoints (order status, order lookup, `placeOrder`) are rate-limited with the existing limiter. The webhook is not rate-limited, but its signature is checked before any other work.

## Review Focus

1. **A webhook and the expiry sweep for the same order at the same moment.** The outcome is exactly one of paid or expired: no SOLD coral on an EXPIRED order, and no released stock on a PAID order. Pinned in Task 5.
2. **The same webhook delivered twice, or out of order** (completed before failed). The order is paid once, and a later failed event doesn't undo it. Pinned in Task 4.
3. **Double-clicking Pay, or a browser retry of `placeOrder`.** The idempotency key gives one order and one reservation set. Pinned in Task 2.
4. **The HitPay API down or slow when payment starts** (a 10-second timeout). The hold is released immediately and the shopper sees the message. No order is left reserving stock. Pinned in Task 2.
5. **The return page opened by someone else with a guessed order number.** It shows nothing without the order cookie, and lookup needs the email. Pinned in Task 3.

---

### Task 1: Configuration, schema, the HitPay client and the fake

**Files:**
- Modify:
  - `src/env.ts` (`HITPAY_API_BASE`, `HITPAY_API_KEY?`, `HITPAY_WEBHOOK_SALT?`, `HOLD_MINUTES`, `EMAIL_TRANSPORT` = log | resend, `RESEND_API_KEY?`, `EMAIL_FROM`)
  - `.env.example`
  - `prisma/schema.prisma` (`Order.accessTokenHash String?`) plus a migration
- Create:
  - `src/modules/payments/{money.ts,signature.ts,hitpay.ts}`
  - `tests/fakes/hitpay-server.cjs`
  - `tests/unit/{payments-money,signature}.test.ts`
  - `tests/integration/hitpay-client.test.ts` (against the fake started in-process)

**Interfaces:**
- `toHitPayAmount(cents: number): string` → `"599.00"`; `fromHitPayAmount(s: string): number` (cents; throws on bad input).
- `signBody(raw: string | Buffer, salt: string): string` and `verifySignature(raw: Buffer, header: string | null, salt: string): boolean`.
- `createPaymentRequest({ amountCents, email, name, orderNumber, redirectUrl, expiresAt }): Promise<{ id, url, status }>`: form-encoded with a 10-second timeout; throws `PaymentStartError` on network failure or non-2xx.
- `getPaymentRequest(id): Promise<{ id, status, amountCents, referenceNumber }>`
- **The fake** (`node tests/fakes/hitpay-server.cjs`, with env `FAKE_HITPAY_PORT=4010`, `APP_WEBHOOK_URL`, `HITPAY_WEBHOOK_SALT`):
  - it checks the `X-BUSINESS-API-KEY` header;
  - it serves `/checkout/:id`, a page with Pay, Fail and Cancel buttons; each posts a signed JSON event to `APP_WEBHOOK_URL` with the HitPay headers, then 302s to `redirect_url?reference=<id>&status=<completed|failed|canceled>`;
  - `/test/requests` lists what it received, for assertions.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
- [ ] **Step 2:** Implement, and apply the migration to the dev and test databases.
- [ ] **Step 3:** Run unit, integration and build, plus `check:security`. Expected: PASS.
- [ ] **Step 4:** Commit `Payments: HitPay client, signatures, fake HitPay, order access token`.

### Task 2: placeOrder

**Files:**
- Create:
  - `src/modules/checkout/{rules.ts,service.ts,actions.ts}`
  - `tests/unit/checkout-rules.test.ts`
  - `tests/integration/place-order.test.ts`

**Interfaces:**
- `checkoutDates(now): { value: "YYYY-MM-DD"; label: string }[]` (6 days, Singapore) and `collectionWindowsFor(date, now)`.
- `termsVersion(text: string): string` (first 12 hex characters of the text's SHA-256).
- `priceOrder(tx, lines, method)` returns `{ items, subtotalCents, deliveryFeeCents, totalCents, containsLivestock, collectionOnly }`.
- `placeOrder(input, ctx: { ip: string; origin: string }): Promise<Result<{ number; checkoutUrl; holdEndsAt; accessToken }>>`
  - It reserves everything in one transaction, then calls `createPaymentRequest`.
  - On a `PaymentStartError` it runs `releaseOrder(number, "Payment couldn't start")` and refuses with "We couldn't start the payment. Nothing was charged. Please try again."
- `releaseOrder(orderNumber, reason, actor)` is shared with the worker.
- The action sets the `cf_order` cookie: HttpOnly, SameSite=Lax, Secure in production, 7 days.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** the date and window rules; totals; the terms version.
  - **Integration:**
    - `"prices come from the database; a price sent by the browser is ignored"`;
    - `"twenty orders for one coral at once: exactly one wins, the others are told it was just bought"`;
    - `"twenty orders of 1 against a stock of 5: exactly five win, stock is never oversold"`;
    - `"the same idempotency key returns the same order"`;
    - `"max per order and collection-only are enforced"`;
    - `"livestock terms must be accepted for livestock"`;
    - `"if HitPay can't be reached, the hold is released and nothing stays reserved"`;
    - `"an order writes history and an access token hash, never the token"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run the integration suite. Expected: PASS.
- [ ] **Step 4:** Commit `Checkout: place an order with reservations`.

### Task 3: The checkout, return, confirmation and lookup pages

**Files:**
- Modify:
  - `src/app/(store)/checkout/page.tsx` (calls `placeOrder`, then shows HoldPanel with the real `holdEndsAt` and a "Pay now" button that goes to HitPay)
  - `src/components/store/HoldPanel.tsx` (counts down to a given end time; the `fasthold` param removed in production)
  - `src/app/(store)/checkout/confirmation/page.tsx` and `src/app/(store)/order-lookup/page.tsx` (server, real orders)
  - `src/lib/order.ts` (retired)
- Create:
  - `src/app/(store)/checkout/return/page.tsx`
  - `src/app/api/orders/[number]/status/route.ts`
  - `src/modules/checkout/lookup.ts`
- Test:
  - `tests/integration/order-access.test.ts`
  - `tests/e2e/checkout-journeys.cjs` (new; starts the fake HitPay; CI runs it on Chromium and WebKit)

**Interfaces:**
- `GET /api/orders/<number>/status` needs `cf_order` to match: `{ status: "waiting" | "paid" | "failed" | "expired", holdEndsAt }`. Otherwise 404.
- `lookupOrder({ number, email })` is rate-limited at 10 per 15 minutes per IP and returns a summary or "We couldn't find that order."
- `retryPayment(number)`, with the cookie, creates a new payment request while the hold lasts.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Integration:** `"order status needs the order cookie"`, `"lookup needs the matching email and is rate-limited"`.
  - **Journeys** (with the fake HitPay):
    - `"Coral-only collection: pay, confirmation shows the order, the coral is Sold on the shop"`;
    - `"Dry goods by delivery"`;
    - `"Mixed order"`;
    - `"Payment fails, then succeeds on Try again"`;
    - `"Hold expiry with HOLD_MINUTES=1 releases the coral"`;
    - `"Order lookup by number and email"`;
    - `"Phone: checkout without sideways scrolling"`;
    - `"No JavaScript errors"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run the journeys and the suites. Expected: PASS.
- [ ] **Step 4:** Commit `Checkout pages use real orders and HitPay`.

### Task 4: The webhook and payment processing

**Files:**
- Create:
  - `src/app/api/webhooks/hitpay/route.ts`
  - `src/modules/payments/webhook.ts`
  - `tests/integration/webhook.test.ts`

**Interfaces:**
- `handleHitPayWebhook(raw: Buffer, headers: Headers): Promise<{ status: 200 | 401 | 400 }>`
- `processPaymentEvent(eventId)`: one transaction, with rules from spec decision 5.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - `"a valid completed event marks the order paid, sells the corals online and takes stock off"`;
  - `"a bad signature is 401, stored as invalid, and changes nothing"`;
  - `"the same event twice is processed once"`;
  - `"failed then completed: paid"`;
  - `"completed then failed: stays paid"`;
  - `"amount mismatch: flagged for review, nothing sold"`;
  - `"paid after the hold expired with items still free: completed and flagged"`;
  - `"paid after the hold expired with an item sold: paid, flagged refund needed"`;
  - `"queued emails: confirmation and new-order"`.
- [ ] **Step 2:** Implement. The guard test treats the webhook route as public: add an explicit allow-list entry with a comment, because it is authenticated by signature, not by `apiActor`.
- [ ] **Step 3:** Run the suites. Expected: PASS.
- [ ] **Step 4:** Commit `HitPay webhook: verified, idempotent payment processing`.

### Task 5: The worker and emails

**Files:**
- Create:
  - `src/modules/worker/{expiry.ts,outbox.ts}`
  - `src/modules/email/{templates.ts,transport.ts}`
  - `scripts/worker.ts`
  - `tests/integration/worker.test.ts`
  - `tests/unit/email-templates.test.ts`
- Modify:
  - `package.json` (`"worker": "tsx scripts/worker.ts"`)
  - `docker-compose.yml` (a `worker` service, dev)
  - `CLAUDE.md` (command)

**Interfaces:**
- `releaseExpiredOrders(now): Promise<number>`, using `releaseOrder`.
- `sendDueEmails(now, transport): Promise<{ sent; failed }>`: backoff of 1, 5, 15 and 60 minutes; FAILED after 5 attempts.
- `renderEmail(template, payload): { subject, html, text }` for `order-confirmation` and `order-new-owner`.
- `transportFromEnv()`: `log` writes `.emails/<timestamp>-<template>.html` (gitignored); `resend` POSTs to `https://api.resend.com/emails` with a Bearer key.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - `"an expired hold releases corals and stock and marks the order expired"`;
  - `"expiry racing a payment: exactly one outcome"` (run both 20 times concurrently);
  - `"two workers never process the same run"` (advisory lock);
  - `"emails retry with backoff and stop at five"`;
  - `"templates show items, method and total, and escape customer text"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run every check:
  - unit, integration, build, `check:security`, contrast;
  - consumer, admin, livestock, products and checkout journeys.
  - Expected: PASS.
- [ ] **Step 4:** Commit `Worker: hold expiry and email outbox`. Then update `docs/HANDOVER.md`, CI (start the fake HitPay for the checkout journeys) and the screenshots of the checkout steps in `docs/design/phase5/`.
