# HitPay integration notes

Taken on 1 Dec 2026 from HitPay's official API documentation, through the Context7 documentation index (docs.hitpayapp.com itself is unreachable from the build environment). Pages:
- `https://docs.hitpayapp.com/apis/guide/online-payments`
- `https://docs.hitpayapp.com/apis/guide/events`
- `https://docs.hitpayapp.com/apis/payment-request/get-payment-status`

Re-check them against the live docs before go-live (Phase 7).

## Endpoints

| | Sandbox | Production |
|---|---|---|
| API base | `https://api.sandbox.hit-pay.com` | `https://api.hit-pay.com` |
| Create payment request | `POST /v1/payment-requests` | same |
| Get status | `GET /v1/payment-requests/{request_id}` | same |
| Hosted checkout (returned as `url`) | `https://securecheckout.sandbox.hit-pay.com/…` | `https://securecheckout.hit-pay.com/…` |

**Auth header:** `X-BUSINESS-API-KEY: <api key>`. The docs' examples also send `X-Requested-With: XMLHttpRequest`.

## Create payment request

- `Content-Type: application/x-www-form-urlencoded`.
- **Mandatory:** `amount`, a decimal string in dollars such as `"599.00"`, and `currency` (`SGD`).
- **Useful optional fields:**
  - `email` and `name`;
  - `purpose` (shown to the buyer);
  - `reference_number` (our order number, which the customer can't edit);
  - `redirect_url`, where HitPay adds the query arguments `reference` (the payment request id) and `status`;
  - `payment_methods[]` (e.g. `paynow_online`, `card`);
  - `allow_repeated_payments` (default false);
  - `expiry_date` (SGT, `YYYY-MM-DD HH:mm:ss`).
- The `webhook` parameter is **deprecated**. Register webhooks in the dashboard instead (Developers → Webhook Endpoints) and subscribe to `payment_request.completed`.
- The response is JSON: `id`, `status: "pending"`, `amount`, `currency`, `reference_number`, `url` (send the customer here), `redirect_url`, `expiry_date`, `created_at`.

## Statuses

`pending`, `completed`, `failed`, `expired`, `canceled`, `inactive`.

## Event webhooks (the recommended kind)

- POST with a JSON body.
- **Headers:**
  - `Hitpay-Signature`;
  - `Hitpay-Event-Type` (e.g. `completed`);
  - `Hitpay-Event-Object` (e.g. `payment_request`);
  - `User-Agent: HitPay v2.0`.
- **Signature:** hex HMAC-SHA256 over the **raw body bytes**, keyed with the **per-webhook salt** shown on the webhook endpoint in the dashboard. This is not the API-key salt. Compare in constant time.
- **Body** (payment request object):
  - `id`, `email`, `amount` (decimal string), `currency`, `status`, `reference_number`;
  - `payments: [{ id, status: "succeeded", amount, currency, refunded_amount, payment_type, fees, … }]`.
- The older per-payment-request callbacks (form-encoded, an `hmac` field over sorted and concatenated parameters with the API-key salt) are **not used** here.

## How Coral Fanatics uses this (Phase 5)

1. **Starting payment.** The order and its reservations are created first. Then a payment request is created with:
   - `amount` = the order total in dollars, formatted from cents with exactly two decimals;
   - `currency: SGD`, `reference_number` = the order number, `email` and `name`;
   - `redirect_url` = `<site>/checkout/return?order=<number>`;
   - `expiry_date` = the reservation expiry (15 minutes).
2. **Only the verified webhook marks an order paid.** Every event is stored first (`PaymentEvent`, unique on the event or payment id, so a repeat is a no-op). The amount must match the order total and the currency must be SGD; a mismatch is flagged for the owner, not paid.
3. **The return page never trusts its query string.** It shows "Confirming your payment…" and polls our own order status. If no webhook has arrived after a minute, it asks the server to check `GET /v1/payment-requests/{id}`. That check only displays the status; it never marks the order paid.
4. **A payment after the hold expired** (late payment) is recorded and the order is flagged "Paid after hold expired" for the owner to resolve, by refunding or by fulfilling if the items are still free.
5. **Secrets** (`HITPAY_API_KEY`, `HITPAY_WEBHOOK_SALT`) live only in the server environment, validated in `src/env.ts`, and are never sent to the browser.
6. **Tests** run against a local fake HitPay (`tests/fakes/hitpay.ts`) that implements the two endpoints and signs webhooks with the documented algorithm.
