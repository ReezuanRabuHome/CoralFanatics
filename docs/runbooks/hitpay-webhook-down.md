# HitPay webhook down

## When to use this

Customers pay but their orders don't become paid. Signs:

- a customer says they paid, but their order is still **Awaiting payment** (or has expired);
- the return page stays on "Payment received, confirming…" for a long time;
- the admin's **System** page, "HitPay webhooks", shows events "Not processed after a try", or many "Refused (signature didn't match)";
- HitPay's dashboard lists a completed payment that the shop has no paid order for.

## How payments are confirmed (read this first)

- When a customer pays, HitPay sends the shop a signed message, the **webhook**, to `https://coralfanatics.com.sg/api/webhooks/hitpay`. Only that verified webhook marks an order paid. Then the corals become Sold, the stock comes off the shelf, and the emails go out.
- The **return page** (where HitPay sends the customer back) only reads. After a minute without a webhook, it asks HitPay about the payment and, if HitPay says it is completed, shows "Payment received, confirming…". It never marks the order paid itself. So a customer can see "Payment received" while the order is still unpaid in the admin: that is the sign the webhook isn't arriving.
- If the webhook comes after the hold ended, the shop still accepts it. If the items are still there, the order is confirmed and flagged **Needs review** ("Paid after the hold expired"); if something was sold meanwhile, it is flagged "refund needed".
- **Never mark an order paid by hand**, in the admin or in the database. There is no button for it on purpose: a hand-made "paid" skips the checks that stop a coral being sold twice and that the amount matches.

## Before you start

- You can open the admin as the Owner or Developer (System is theirs), and the shop's HitPay dashboard.
- For the server steps:

  ```bash
  cd /opt/coralfanatics
  alias dc='docker compose -f deploy/docker-compose.prod.yml'
  ```

## Steps

1. **Is the shop up?** `curl -fsS https://coralfanatics.com.sg/api/health` should answer `{"db":"ok",…}`. If not, the webhook can't arrive either: follow [incident](incident.md) first.
2. **Look at System > HitPay webhooks:**
   - **"Not processed after a try"** lists events the shop received and kept but couldn't process (the table shows the order, when it came, and the tries). HitPay retries them. If they stay, the server log says why:
     ```bash
     dc logs --since 2h app | grep -i webhook
     ```
     Copy what it says and call the developer.
   - **"Refused (signature didn't match)"** growing: the salt on the server isn't the one on HitPay's webhook endpoint. Compare them (HitPay dashboard, **Developers > Webhook Endpoints**; `HITPAY_WEBHOOK_SALT` in `deploy/.env.production`) and fix the server's ([key rotation](key-rotation.md), "HitPay webhook salt"). **Settings > Payments** also shows the "Last refused webhook".
   - **Nothing at all,** and **Settings > Payments** shows "Last webhook" long ago or "None received yet": HitPay isn't sending to the shop. Go to step 3.
3. **Check HitPay's webhook endpoint** in the HitPay dashboard (**Developers > Webhook Endpoints**):
   - the address is exactly `https://coralfanatics.com.sg/api/webhooks/hitpay`;
   - it is subscribed to the completed payment event (`payment_request.completed`) and the failed one;
   - it is the live account's endpoint, not the sandbox's (staging and production use separate accounts).
   Fix anything that's off. If HitPay's dashboard offers to resend a webhook for a payment, use it for each missed one.
4. **Check Cloudflare isn't blocking it.** A Cloudflare Access policy, a WAF rule or "Under Attack" mode on `/api/webhooks/hitpay` stops HitPay's calls. That path must stay open to everyone; the signature is the lock.
5. **Find the paid-but-unconfirmed orders.** In HitPay's dashboard, list the completed payments for the affected time. For each, find its order in the admin by the order number (HitPay shows it as the reference, `CF-…`):
   - **Orders > Awaiting payment**, and **Orders > All** filtered to Payment "Unpaid", "Pending" or "Expired" for the same days;
   - an order that HitPay says is paid but the admin doesn't is one to sort out.
6. **Once webhooks arrive again**, HitPay's retries (or a resend) confirm those orders by themselves. Check each one on its order page. Orders flagged **Needs review** are for the Owner to resolve on the order page.
7. **If a payment's webhook never comes,** the order can't be confirmed: don't mark it paid. Tell the customer, refund the payment in HitPay's dashboard, and ask them to order again (the corals are back on sale once the hold ends). If the order is still in the admin, record the refund there (the Owner's **Record refund**).

## How to check it worked

- A new test payment (the team's own small order) shows as paid in the admin within seconds, and the confirmation email is sent.
- **System > HitPay webhooks** shows "None" not processed, and no new refused ones.
- **Settings > Payments** shows a recent "Last webhook".
- Every completed payment in HitPay's dashboard for the affected days matches a paid (or refunded) order in the admin.

## If it goes wrong

- **The events fail every time** with the same error in the log: it is a fault in the shop's code or data. Call the developer, and send them the order numbers. The events are kept, so once it is fixed they are processed on HitPay's next retry.
- **A customer was charged twice** (paid, then paid again): the order is flagged **Needs review** "Paid twice". The Owner refunds the extra in HitPay, then presses **Refunded the extra payment** on the order.
- **You can't reach HitPay's dashboard:** check HitPay's status page and contact HitPay support. Payments stay with HitPay until they are paid out, so nothing is lost while you wait.
