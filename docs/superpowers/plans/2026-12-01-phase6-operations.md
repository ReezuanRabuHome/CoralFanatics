# Phase 6: Operations — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Real Orders, Customers, Reports, Overview and Settings screens on the database, with a fulfilment state machine, customer emails, cancel and refund handling, PDPA tools and Excel exports. Sample data leaves the admin.

**Architecture:**
- `src/modules/orders/`: pure `fulfilment.ts` transitions, plus a service and actions.
- `src/modules/customers/`, `src/modules/reports/` and `src/modules/settings/` follow the same pattern.
- Lists use the shared table (`src/components/admin/table/`, `src/modules/shared/table-query.ts`, `src/lib/xlsx.ts`).
- Emails go through the Phase 5 outbox (`src/modules/email/`).

**Tech Stack:** Next.js 16, Prisma 7, PostgreSQL (`date_trunc` with `AT TIME ZONE 'Asia/Singapore'` for reports), exceljs, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-phase6-operations-design.md`; screens from `docs/planning/06-admin-dashboard.md` §2, §6–§10.

## Global Constraints

- **Payment status** is set only by the payment system (the webhook), except the Owner's audited "Record refund". Fulfilment is advanced by staff, one valid step at a time.
- **Every state change** is a conditional update that writes `OrderStatusHistory` and `AuditLog`. Stock changes write `InventoryMovement` (append-only).
- **Permissions:**
  - Staff view orders and advance fulfilment;
  - only the Owner cancels paid orders, records refunds, uses PDPA tools and edits Staff permissions;
  - Reports need `reports.view`; revenue figures need `dashboard.revenue`.
  - Every admin page calls `requirePermission`; every action calls `requireActor()` and a service that re-checks.
- **Secrets are never shown.** Settings shows "Set ✓" or "Not set" for env keys.
- Singapore days and weeks (Monday start). Money is integer cents, shown as S$.
- Unconfirmed business facts stay in `src/config/placeholders.ts`. Settings shows them read-only.
- **Look:** Deep sea admin tokens, Newsreader page titles, gold primary buttons, `field` borders, 44 px tap targets, iPad and phone first-class, plain copy. Prototype markers are removed from screens that become real.

## Review Focus

1. **Two staff press Advance on the same order at once.** One step happens; the other sees "This order changed. Refresh and try again." Pinned in Task 1.
2. **Cancelling a paid order whose coral was already handed over.** The dialog's "not returnable" choice sends it to LOST, not AVAILABLE. Pinned in Task 1.
3. **Anonymising a customer with an open, unpaid order.** It is refused with "Wait until open orders are finished or cancelled." Pinned in Task 3.
4. **A report over a range that crosses midnight Singapore time and UTC.** Orders are bucketed by Singapore day. Pinned in Task 4.
5. **An order email to a customer whose order was anonymised before the worker sent it.** The outbox skips it and marks it CANCELLED. Pinned in Task 1.

---

### Task 1: The orders service

**Files:**
- Create:
  - `src/modules/orders/{fulfilment.ts,service.ts,actions.ts,query.ts,export.ts}`
  - `tests/unit/fulfilment.test.ts`
  - `tests/integration/orders.test.ts`
- Modify:
  - `src/modules/auth/permissions.ts` (`orders.cancelPaid`, `orders.refund`, `customers.pdpa`: Owner, plus Developer where Deliverable 6 §10 allows), with matrix tests
  - `src/modules/email/templates.ts` (`ready-for-collection`, `out-for-delivery`, `order-cancelled`)
  - `src/modules/worker/outbox.ts` (skip emails for anonymised customers)

**Interfaces:**
- `nextFulfilment(method, status): FulfilmentStatus | null` and `canCancel({ paymentStatus, role })`.
- `advanceOrder(actor, { number, to, emailCustomer: boolean })`
- `cancelOrder(actor, { number, reason, notReturnable: string[] /* specimen codes */ })`
- `recordRefund(actor, { number, amountCents, reference, note })`
- `resolveReview(actor, { number, outcome: "refunded" | "fulfil", note })`
- `addOrderNote(actor, { number, body })`
- `listOrders(actor, OrderQuery)`, with tabs: `fulfil`, `collections-today`, `deliveries-today`, `awaiting-payment`, `review`, `all`.
- `getOrder(actor, number)`; `exportOrders`.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** every transition, valid and invalid.
  - **Integration:**
    - `"advance writes history, audit and the customer email"`;
    - `"two advances at once: one wins"`;
    - `"staff can't cancel a paid order or record a refund"`;
    - `"cancelling a paid order returns stock with movements; not-returnable corals go to lost"`;
    - `"a refund can't exceed what was paid"`;
    - `"needs review resolution"`;
    - `"tabs show the right orders on Singapore days"`;
    - `"export matches the list"`;
    - `"emails to anonymised customers are skipped"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run the suites. Expected: PASS.
- [ ] **Step 4:** Commit `Orders service: fulfilment, cancel, refund, review, notes`.

### Task 2: The order screens and packing slip

**Files:**
- Modify:
  - `src/app/admin/(app)/orders/page.tsx` (real, shared table, tabs)
  - `src/app/admin/(app)/orders/[number]/page.tsx` (real detail)
- Create:
  - `src/app/admin/(app)/orders/[number]/{OrderActions.tsx,Timeline.tsx}`
  - `src/app/admin/(app)/orders/[number]/packing-slip/page.tsx` (print CSS)
  - `src/app/api/orders/export/route.ts`
- Test: `tests/e2e/orders-journeys.cjs` (new; it creates paid orders through the Phase 5 fake HitPay flow, or directly through a test helper in `scripts/e2e-setup.ts`; CI runs Chromium and WebKit)

- [ ] **Step 1:** Write the journeys and run them. Expected: FAIL.
  - `"Staff prepare and hand over a collection order on iPad; the email is queued"`;
  - `"Delivery order: out for delivery, delivered"`;
  - `"Owner cancels a paid order and records the refund"`;
  - `"Packing slip shows items without prices"`;
  - `"Tabs: Today's collections"`;
  - `"Phone: no sideways scroll"`;
  - `"No JavaScript errors"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run the journeys. Expected: PASS.
- [ ] **Step 4:** Commit `Order screens and packing slip`.

### Task 3: Customers and the PDPA tools

**Files:**
- Create:
  - `src/modules/customers/{service.ts,actions.ts,query.ts,export.ts}`
  - `src/app/admin/(app)/customers/{page.tsx,[id]/page.tsx,[id]/PdpaTools.tsx}`
  - `src/app/api/customers/[id]/export/route.ts` (Owner, JSON download)
- Modify: `src/app/admin/(app)/[section]/page.tsx` (remove `customers`)
- Test: `tests/integration/customers.test.ts`, `tests/e2e/orders-journeys.cjs`

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - `"totals count paid orders minus refunds"`;
  - `"PDPA export has everything about the customer and nothing about others"`;
  - `"anonymise removes personal data and keeps the money"`;
  - `"anonymise is refused while an order is open"`;
  - `"staff can't use the PDPA tools"`;
  - a journey: `"Owner anonymises a customer after typing their email"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: PASS.
- [ ] **Step 4:** Commit `Customers and PDPA tools`.

### Task 4: Reports

**Files:**
- Create:
  - `src/modules/reports/{sales.ts,livestock.ts,valuation.ts,reconciliation.ts,export.ts}`
  - `src/app/admin/(app)/reports/page.tsx` (tabs per report)
  - `src/app/api/reports/export/route.ts`
- Test: `tests/unit/report-buckets.test.ts`, `tests/integration/reports.test.ts`

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - fixed data sets with exact expected numbers for every report;
  - `"Singapore day buckets across midnight"`;
  - `"weeks start on Monday"`;
  - `"staff without reports.view are refused"`;
  - `"exports match"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: PASS.
- [ ] **Step 4:** Commit `Reports with Excel export`.

### Task 5: The Overview, Settings, and sample data out

**Files:**
- Modify:
  - `src/app/admin/(app)/page.tsx` (real Overview)
  - `src/app/admin/(app)/[section]/page.tsx` (remove `reports`, `settings` and `system` once real)
- Create:
  - `src/app/admin/(app)/settings/{page.tsx,StaffPermissions.tsx,Notifications.tsx}`
  - `src/app/admin/(app)/settings/audit/page.tsx`
  - `src/app/admin/(app)/system/page.tsx`
  - `src/modules/settings/{service.ts,actions.ts}`
  - `src/modules/overview/service.ts`
- Delete: `src/data/sample.ts`, once nothing imports it. Run `grep -r "@/data/sample" src` and expect no result.
- Test:
  - `tests/integration/{overview,settings}.test.ts`
  - `tests/e2e/admin-journeys.cjs` (update the Overview checks)
  - `tests/e2e/orders-journeys.cjs`

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - `"needs attention counts"`;
  - `"revenue cards only with dashboard.revenue"`;
  - `"owner turns off staff publishing; staff then can't publish"`;
  - `"settings shows key status, never values"`;
  - `"audit log filters and export"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run every check:
  - unit, integration, build, `check:security`, contrast;
  - every journey file.
  - Expected: PASS.
- [ ] **Step 4:** Take screenshots into `docs/design/phase6/` and look at each. Update `docs/HANDOVER.md` and `CLAUDE.md`. Commit `Overview, settings, audit log; sample data removed`.
