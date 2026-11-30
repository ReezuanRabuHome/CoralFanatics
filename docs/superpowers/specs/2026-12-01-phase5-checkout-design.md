# Phase 5: Cart, checkout, HitPay and reservations

**Status:** written 1 Dec 2026 while the developer was asleep ("continue … without having to ask me"). Every decision below is my call unless it quotes an earlier approval. Visible changes are listed in `docs/design-issues-for-review.md`.

**Roadmap:** Deliverable 10, Phase 5, the highest-risk phase. Reservation and transaction design: Deliverable 8. HitPay facts: `docs/planning/hitpay-integration-notes.md`.

## Why

Shoppers must be able to buy, and the shop must never sell the same coral twice or more stock than it has. A coral is held for the shopper while they pay. Only HitPay's verified webhook marks an order paid (CLAUDE.md).

## Goals

1. **Checkout places a real order.** The server prices everything, then reserves the coral pieces and stock in one transaction. The shopper is then sent to HitPay's hosted checkout.
2. **"Held for you" shows the real hold.** The panel counts down the actual 15-minute reservation and keeps the approved motion.
3. **A verified HitPay webhook marks the order paid**, idempotently, with amount checks. A paid order turns its corals SOLD (online) and takes its counted stock off the shelf.
4. **A worker releases expired holds** and sends the email outbox: order confirmation to the customer, new-order notice to the shop.
5. **The return page, confirmation and order lookup show real orders.**
6. **The tests the roadmap names:**
   - parallel checkouts on one coral: exactly one wins;
   - parallel checkouts on stock never oversell;
   - webhook: valid, bad signature, duplicate, out of order, amount mismatch, late payment;
   - price tampering;
   - E2E: coral-only, dry-goods-only, mixed, collection, delivery, payment failure and hold expiry, against a local fake HitPay.

## Non-goals

- Live HitPay keys, and registering the webhook URL in the dashboard (Phase 7, with the shop's account).
- Postal-code address lookup (OneMap), which needs network access the build environment doesn't have. Address entry is manual, with 6-digit postal code validation; the lookup is a Phase 7 item.
- Customer accounts, discount codes (v1.1), and refunds from the admin (Phase 6 records refunds made in HitPay).
- Order management screens (Phase 6).

## Decisions (my calls)

1. **The bag stays in the browser** (`localStorage`, resolved by the server as in Phase 4).
   - The `Cart` table stays unused until customer accounts (v1.1). A server cart adds nothing for guest checkout.
   - Every checkout re-prices and re-checks everything on the server.
2. **Placing an order** is the server action `placeOrder` with:
   - the lines: coral codes or variant ids with quantities, never prices;
   - contact details: email, name, phone (Singapore format);
   - the method, collection or delivery, with the date and window, or the address;
   - livestock terms accepted;
   - an idempotency key the page generates once per attempt.

   In one transaction:
   - **Order number:** taken from `OrderSequence`, `CF-10001` onward.
   - **Customer:** upserted by email (lower-cased).
   - **Prices:** every line is priced from the database.
   - **Rules:**
     - `maxPerOrder`: "You can buy up to 2 of these per order.";
     - collection-only products force collection: "Some items can only be collected in store.";
     - the livestock terms must be accepted when the order contains livestock.
   - **Corals:** each is reserved with a conditional `UPDATE … WHERE status='AVAILABLE'` to RESERVED, with `reservedOrderId` and `reservedUntil` set to now + 15 minutes.
   - **Counted stock:** reserved with `UPDATE "InventoryItem" SET reserved = reserved + q WHERE onHand - reserved >= q`, plus a `StockReservation` row each.
   - **Totals:** delivery fee from configuration; GST 0 (the shop isn't GST-registered).
   - **History:** an `OrderStatusHistory` row.

   If any line can't be reserved, nothing is kept. The shopper sees which items are gone ("CF-SPS-0142 was just bought by someone else.") and the bag drops them.

   The same idempotency key returns the same order rather than a second one.
3. **Starting payment.**
   - After the transaction commits, the server creates the HitPay payment request:
     - amount in dollars with two decimals;
     - SGD;
     - `reference_number` = the order number;
     - `redirect_url` = `/checkout/return?order=<number>`;
     - `expiry_date` = the hold's end in SGT.
   - The `Payment` row stores the request id and checkout URL.
   - If HitPay can't be reached, the order is cancelled and released at once, and the shopper sees "We couldn't start the payment. Nothing was charged. Please try again."
   - If HitPay isn't configured (no key in the environment), checkout fails closed with the same message, and the error is logged.
4. **The order cookie.** `placeOrder` sets an HttpOnly, Secure, SameSite=Lax cookie `cf_order` holding the order number and a random token. The token is stored hashed on `Order.accessTokenHash` (new column) and lasts 7 days. The return and confirmation pages use it to show the order without asking for the email again. Order lookup by number + email works without it and is rate-limited.
5. **The webhook** is `POST /api/webhooks/hitpay`.
   1. Read the raw body and verify `Hitpay-Signature` (HMAC-SHA256 with `HITPAY_WEBHOOK_SALT`, constant-time). An invalid signature returns 401 and is stored with `signatureValid=false` for the System page.
   2. Store a `PaymentEvent` with `dedupeKey` = `<payment request id>:<status>:<first payment id or "-">`. A repeat key is a no-op that answers 200.
   3. Process it in one transaction.

   For `status: completed`:
   - The amount and currency must equal the order total in SGD. Otherwise: `needsReview`, reason "Paid amount doesn't match the order total", with no change to stock.
   - If the order is still PENDING_PAYMENT with its reservations active, the order becomes CONFIRMED / PAID, and:
     - reserved corals go to SOLD (`soldChannel ONLINE`, `soldAt`, `soldPriceCents` = the line price, `soldOrderItemId`);
     - each stock reservation is CONSUMED, with `onHand -= q`, `reserved -= q` and a `SALE_ONLINE` movement;
     - the `Payment` is COMPLETED with `paidAt`;
     - history rows are written;
     - confirmation and owner-notification emails are queued.
   - **Late payment** (the order already EXPIRED and its hold released): if every item is still free, the server takes it now and completes as above, with `needsReview` reason "Paid after the hold expired; items were still available". If any item is gone, the order is set `paymentStatus=PAID`, status stays EXPIRED, and `needsReview` reason "Paid after the hold expired; some items were sold — refund needed".
   - An order already paid ignores the event (idempotent).

   For `failed`, `expired` or `canceled`: the Payment row is updated, and the hold is kept until it expires, so the shopper can try again from the return page.
6. **The return page** (`/checkout/return?order=`) never trusts its query string.
   - It shows the Held-for-you panel with "Confirming your payment…" and polls `GET /api/orders/<number>/status`, which needs the `cf_order` cookie and returns only the status words.
   - **Paid:** the page goes to the confirmation.
   - **Failed or cancelled at HitPay:** it shows "Payment didn't go through. Your items are still held for 12:34." with **Try again**, which creates a new payment request for the same order while the hold lasts.
   - **No webhook after 60 seconds:** the server asks HitPay for the status (`GET /v1/payment-requests/{id}`) and shows "Payment received, confirming…". It never marks the order paid from that check.
7. **The worker** (`npm run worker`; `scripts/worker.ts`, run with tsx; a `worker` service in Docker Compose) loops every 30 seconds:
   - **Expired holds:** each order past `reservationExpiresAt` that is still PENDING_PAYMENT becomes EXPIRED. Its corals go back to AVAILABLE with the reservation cleared, its stock reservations are RELEASED with `reserved -= q`, and history is written. Each order runs in its own transaction with conditional updates, so it is safe against a webhook arriving at the same moment.
   - **Email outbox:** PENDING emails due now are sent through the configured transport, with exponential retries and at most 5 attempts.
   - **Transports:** `log` (default; writes the rendered email to `.emails/` and the log) or `resend` (Resend's HTTP API with `RESEND_API_KEY`). Resend's free tier covers 3,000 emails a month, so there is no running cost at this shop's volume. The live key is a Phase 7 item.
   - Each run takes a PostgreSQL advisory lock, so two workers never overlap.
8. **The emails** are plain HTML with a text fallback, in the shop's voice, with no tracking pixels:
   - "Your order CF-10043 is confirmed" (items, collection or delivery details, total, the shop's contact details from placeholders);
   - "New order CF-10043", to the shop email in placeholders.
9. **Livestock terms:** the checkbox text comes from `policies.livestockTerms`. The order records `livestockTermsVersion` (a short hash of the text) and `termsAcceptedAt`.
10. **Dates and windows** come from the server in Singapore days: the next 6 days, with collection windows from placeholders. Same-day collection is allowed until 2 hours before the window ends. Delivery dates start tomorrow.
11. **The fake HitPay** for tests and local development is `tests/fakes/hitpay-server.cjs`, on port 4010.
    - It implements `POST /v1/payment-requests` and `GET /v1/payment-requests/:id`.
    - It serves a checkout page with **Pay**, **Fail** and **Cancel** buttons.
    - It sends signed event webhooks to the app, then redirects to `redirect_url` with `reference` and `status`.
    - The app reads `HITPAY_API_BASE`: the sandbox URL by default, the fake in tests.

## Tests

- **Unit:**
  - money to the HitPay amount string;
  - signature verify (good, bad, wrong length);
  - dedupe key;
  - date and window rules;
  - totals.
- **Integration:**
  - placeOrder: prices from the database; a client price is ignored (tamper); max per order; collection only; livestock terms; idempotency key; 20 parallel orders for one coral (exactly one wins); 20 parallel orders for a stock of 5 at qty 1 (exactly 5 win, never oversold); a failed HitPay start releases everything;
  - webhook: valid; bad signature (401, stored, no change); duplicate (no-op); expired-then-paid; amount mismatch; failed then completed; order already paid;
  - worker: expiry releases corals and stock; an expiry racing a payment (exactly one outcome); outbox retries and stops at 5.
- **E2E** (Chromium locally, WebKit in CI, with the fake HitPay started by the journey script):
  - coral-only collection;
  - dry goods by delivery;
  - mixed order;
  - payment failure then retry;
  - hold expiry with a fast hold (`HOLD_MINUTES` env set to 1 in tests);
  - order lookup by number and email;
  - the coral shows Sold on the shop after payment, and in the admin with the order number.
