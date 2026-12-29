# Owner tasks

For the Owner. Staff don't see these sections in the admin, and the server refuses them if they try.

## Users and roles

Who can sign in, and as what, is on **Users & roles**.

- **Staff** add corals and products, adjust stock and prepare orders. They don't see revenue or change prices unless you turn that on (next section).
- **Owner** does everything: refunds, settings, users, reports, customers' data.
- **Developer** does the technical work and sees reports, the audit log and System, but not refunds or settings. A Developer can manage Staff accounts only if you tick **Can manage Staff accounts** on their row.

To add someone:

1. **Users & roles > Invite someone.**
2. Their **Email** and **Role**, then **Create invite link**.
3. Copy the **One-time link** and send it to them yourself. It works once and lasts 72 hours. It stays under **Open invites** until it is used; **Revoke** it if it went to the wrong person.
4. They choose a password. Owners and Developers must also set up two-factor login before they can use the admin. Staff don't have to (your decision, 2 Dec); for a Staff member you can still tick **Require it** to make two-factor compulsory.

You can have several Owners and as many Staff as you need: invite each person with their own email. Every Owner can manage every other account, other Owners included.

Other actions on each person's row:

- **Reset link:** for a forgotten password. Send them the link; it works once and lasts 2 hours.
- **Clear two-factor:** a Staff member lost their phone and backup codes. They set it up again at their next sign-in. An Owner's or Developer's two-factor is cleared on the server only: ask the developer.
- **Disable:** someone leaves. They are signed out at once and can't sign in. Their history stays. **Enable** lets them back in.
- The role list changes their role.

There must always be one active Owner, and nobody can change their own role or disable themselves. Every change goes into the **Audit log**. The full steps, including what to do when a developer leaves, are in the staff on- and offboarding runbook (`docs/runbooks/staff-on-offboarding.md`).

## What Staff may do

**Settings > Staff permissions** has four switches:

- **View revenue:** sales figures on the Overview, and each customer's total spent.
- **Publish** (on by default): put corals and products on the shop, new ones included, and take them off. Staff set a new item's price while it is a draft and publish it themselves. When it's off, Staff save drafts and you publish.
- **Change prices** (off by default): change the price of a coral or product that has been on sale, and record an in-store sale at another price than the list price. Without it, Staff can still price a new item before its first publish.
- **Manage members** (on by default): add, edit, renew and end memberships, and change their codes. Only you choose what a membership covers. When it's off, Staff can still look members up.

Press **Save Staff permissions**. Staff see the change on their next page.

![Settings on an iPad](../design/phase6/8-settings-ipad.jpg)

Also on Settings:

- **Notifications:** the email addresses that get the shop's "New order" and "Order … needs a look" emails, one per line, up to 5. **Save at least one before taking real orders**; until then those emails go nowhere.
- **Payments:** whether HitPay is "Live" or "Sandbox", and whether the key and salt are set (never their values), with the last webhook received.
- **Store details:** the shop's phone, email, links, delivery and policy blanks (see "Store details" below). Under **Not changed here** are the facts set elsewhere: the shop name and website, each outlet (change it in **Outlets**) and the checkout hold.

## Outlets

**Settings > Outlets** lists the shop's outlets: their address, opening hours and what each one holds. Only the Owner changes them.

- **Add outlet:** its name (for example "Changi Road (Hexacube)"), a **Short name** shoppers read ("At Changi Road"), the street address, postal code and the opening hours of each day (untick a day it is closed). Shoppers see it straight away: in the footer, on the homepage and at checkout.
- **Edit:** change any of these. Opening hours set the collection times shoppers can choose: each open day is split in two at about its middle (12pm to 8pm gives 12:00 – 16:00 and 16:00 – 20:00), and same-day collection closes 2 hours before a time ends.
- **Close outlet:** shoppers stop seeing it and can't collect there; its history stays. It can only be closed once it holds no corals and no stock and has no collections waiting: the message says what is still there, so Staff can move it first. **Reopen** brings it back.

Every change is in the audit log. The delivery fee is in **Store details** (next section), not here.

## Store details

**Settings > Store details** holds what the shop, checkout, emails and policy pages say about the shop. Only the Owner sees it. Each box shows in grey what the shop shows while it is empty, so a box you leave empty keeps saying "to be confirmed" on the shop, exactly as today.

- **Shop:** the **Phone** (in the footer, on the order confirmation, in the order emails and on the policy pages) and the **Email** (on the confirmation, in the emails and on the policy pages; it is also where the shop's own new-order emails go until you save addresses under **Notifications**); the **WhatsApp number** (best with +65, for example +65 9123 4567; an 8-digit number starting with 8 or 9 is taken as Singapore) and up to 5 **Social links** (a name such as Instagram and an address starting with `https://`), which show in the footer only once saved; and the **Legal name** used in the terms of sale.
- **Delivery:** the **Delivery days** in words (for example "Tuesdays and Fridays"; the checkout still offers the next six days), the **Delivery times** shoppers choose from, the **Delivery fee** and **Free delivery from**. A free-from of 0 means delivery is never free; a fee of 0 means delivery is always free.
- **Policy blanks:** the values the draft policies leave open: how long a paid order waits for collection, the livestock report window and remedy, the returns window, how long records are kept, and the Data Protection Officer. The policy wording itself stays as drafted; a saved value shows without "(to be confirmed)".

Press **Save store details**. The shop shows the change within a few seconds. A fee change applies to orders placed after it: an order already waiting for payment keeps the fee it was given. Every save is in the audit log with what changed.

After saving, open the shop and check the footer, a policy page and the checkout's delivery line.

## Memberships

Members and how Staff add, renew and end them are in the daily guide ("Members"). Three things are yours only.

**What a membership covers.** A new membership covers everything. When you add a member, the **Covers** field (Staff don't see it), or later **Change what it covers** on the member's page, lets you choose **Everything** or **Chosen sections**: the shop's top-level sections, such as Corals, Marine life, Equipment and Additives. The discount then comes off only the items in those sections; at checkout the customer sees, for example, "Member code applied: 15% off equipment and additives" and which items it doesn't cover. Delivery is never discounted. An order keeps what the membership covered when it was placed.

**The Manage members switch** (Settings > Staff permissions, previous section) decides whether Staff add and change memberships.

**Remove details**, for a PDPA request from a member. The membership must have ended first (**End now**). **Remove details** clears the name, email, phone and staff note for good; the code stays retired (never given out again), and the rate, dates and orders with their discounts are kept. To confirm, type the membership's code. It can't be undone, and the membership can't be renewed afterwards: add a new member if they come back. A customer's **Export data** (next sections) includes any membership with the same email.

**Export to Excel** on the Members list (yours only) downloads the list as filtered, with names, emails and phones. Staff do see members' emails and phones on screen, so they can find a member who comes into the shop; for online customers they see only the name and phone.

Every change to a membership is in the audit log, with which details changed but not the details themselves.

The Sales by section report shows member discounts in its **Discounts** row and counts the **Orders with a member code**. The Orders export has each order's **Discount** and **Member code**.

## Deleting from the catalogue

Only the Owner (and the Developer) can delete. Staff archive products and hide categories instead, and you can delete later. A delete is for good: it can't be undone, and it is in the audit log with what went.

Anything an order points at can only be archived, so past orders, receipts and the reports always read the same. What can go:

- **A category** with nothing in it (no sub-categories, no products or corals): the bin next to it on **Categories**. Otherwise it says how many items to move or delete first. The four groups (Corals, Marine life, Equipment, Additives) can't be deleted: **Rename** one, or hide it with the eye button, and the shop's menu follows.
- **A brand** no product uses: **Delete** on **Brands**. A used brand's Delete is greyed out and says how many products use it.
- **A species** with no corals and no orders: **Danger** at the bottom of the species page. Otherwise it says how many corals to delete or move first.
- **A product** never ordered and not in a checkout right now: **Danger** at the bottom of the product's page, which removes its sizes, its stock at every outlet, its stock history and its photos. Save any changes first. On the **Products** list you can also tick several and press **Delete**: the ones that can go are deleted, and the summary lists the ones kept, with why.
- **A size** never ordered and not in a checkout: **Delete size** on that size. A product's last size can't go: delete the product instead.
- **A coral or unique piece** that isn't in an order, isn't held in a checkout, wasn't sold in store and wasn't marked lost (a sale in store or a loss stays as its record for the Livestock report): **Danger** on its page. Otherwise the Danger section says why it stays. A draft that was never published is discarded with **Discard draft** as before.

A deleted coral's ID is never used again: the next coral gets the next number. A deleted coral also leaves the Livestock report, so delete only test or mistaken corals; use its statuses for the rest.

## Refunds and cancellations

Money always goes back through **HitPay's dashboard first**. The admin then records what you did, so the reports and the order match. The admin never sends money itself.

**A whole refund (or part of one) on a paid order:**

1. Refund the payment in HitPay's dashboard. Note HitPay's reference.
2. Open the order in the admin and press **Record refund**.
3. Enter the **Amount (S$)** you refunded, the **HitPay reference** and a **Note** (for example "refunded to PayNow").
4. Press **Record refund**. Recording it doesn't change stock.

**Cancelling a paid order:**

1. Open the order and press **Cancel order**.
2. For each coral, tick **Not returnable (died or handed over)** if it shouldn't go back on sale (it goes to Unavailable, lost). For each counted product, tick **Keep off the shelf (already handed over)** if the stock shouldn't go back. Unticked items go back on sale.
3. Give a **Reason**, then **Cancel order**. The customer is emailed that the order is cancelled.
4. Refund the payment in HitPay, then press **Record refund** on the order. Until the refund is recorded, the order stays in **Needs review** ("Cancelled after payment: refund to record").

Staff can cancel an order that hasn't been paid yet: the held items go back on sale.

**Orders that need a review** (**Orders > Needs review**, also on the Overview): the shop flags an order when a payment doesn't fit, for example paid twice, paid after the hold ended, or a wrong amount. Staff can't prepare it until you decide. Open it, read the reason, and choose what you did:

- **Refunded in HitPay:** you refunded all of it. Records the refund and cancels the order; you choose which items come back on sale.
- **Refunded the extra payment:** for "Paid twice": you refunded only what was paid over the total. The order carries on as it is.
- **Fulfil anyway:** you kept the money. Clears the flag so the order can be prepared.

![An order as the Owner sees it: Mark preparing, Record refund and Cancel order](../design/phase6/3-order-detail-desktop.jpg)

**Undoing an in-store sale or a loss:** open the coral and press **Undo sale** or **Restore lost coral**, and say why. It goes back on sale with the same ID, and the history keeps a record. Only an Owner can do this.

**A pre-order the supplier can't supply:** customers can't cancel a pre-order once paid, but you can. Refund it in HitPay's dashboard, then press **Cancel order** with the reason (for example "Supplier can't supply"), and record the refund as above. The rest of the order's stock goes back on the shelf; the pre-order item had none. To refund only the pre-order item and send the rest, record a refund of that item's price, then press **Mark arrived** so the rest can go out.

## Reports

**Reports** (Owner and Developer) has five tabs. Pick the dates (or **Last 30 days**, **This month**, **Last month**) and each tab has **Export to Excel** with the same rows and totals.

- **Sales:** paid orders by Singapore day, week or month, with refunds and net.
- **Sales by section:** what the paid orders bought, by shop section, with delivery fees and refunds.
- **Livestock:** corals listed and sold, online and in store.
- **Inventory valuation:** stock on hand now, valued at cost.
- **Payments:** each payment HitPay took, to match against HitPay's payouts.

![Reports on an iPad](../design/phase6/7-reports-ipad.jpg)

The **Overview** shows today's, the last 7 days' and the last 30 days' sales from the same figures.

## Customers' data requests (PDPA)

When a customer asks what the shop holds about them, or asks to be removed:

1. **Customers**, find them (by name, email or phone), and open them.
2. **Export data** downloads everything held about them as a file. Send it to them if they asked for a copy.
3. **Anonymise** removes their personal data for good: name, email, phone, saved addresses, notes and marketing consent, the contact and delivery details on their orders, and their details in sent emails and in HitPay's payment records. Their orders, amounts, payments and refunds are kept, as "Anonymised customer", so the accounts still add up.
4. To confirm, type their email and press **Anonymise customer**. This can't be undone, so export first if you need a copy.

Anonymise waits until their open orders are finished or cancelled (and any refund due is recorded).

![A customer with Export data and Anonymise](../design/phase6/6-customer-detail-desktop.jpg)

Staff see only a customer's name and phone.

## The audit log and System

- **Audit log** (from the menu, Settings or System): every change made in the admin, newest first: who, what, when and from where. **Show details** gives the before and after. Filter by date, person or action, and **Export to Excel** to keep a copy.
- **System:** how the shop's server is doing: the version, the database, the emails waiting to send and any that failed, and HitPay's webhooks (any "Not processed after a try" or refused). It is read-only.

![System on a desktop](../design/phase6/10-system-desktop.jpg)

## An email about failed sign-ins

If someone types 10 wrong passwords or codes for one admin account within 15 minutes, from anywhere, that account's sign-in is paused until 15 minutes after the last wrong try, and every Owner gets an email headed "Several failed sign-ins for the Staff account …" (or Owner, or Developer), with the account's address partly hidden (at most once an hour per account). It goes to your own admin account's email address, not to the Settings notification addresses, so use an inbox you read.

- If it was a team member who forgot their password, send them a reset link from **Users & roles**.
- If not, send a reset link anyway and, for Staff, tick **Require it** under two-factor.
- **Settings > Audit log** lists each pause as `auth.login_blocked`.

## What to do if something looks wrong

Check the screen named here first; if it still looks wrong, call the developer and say what you saw and when. The developer's step-by-step instructions for each case are in `docs/runbooks/`.

- **A customer says they paid, but the order isn't paid,** or the System page shows HitPay webhooks "Not processed after a try": check HitPay's dashboard for the payment. Don't hand anything over and don't mark anything paid: only HitPay's confirmation does that. Call the developer (runbook: HitPay webhook down).
- **An order is in Needs review:** read the reason on the order and choose one of the three actions above.
- **Customers say they got no email,** or System shows emails failing or piling up: check **Settings > Notifications** has a real address, then call the developer.
- **Corals stay "Reserved" long after checkouts should have ended,** or "Emails waiting to send" keeps growing: the background worker may have stopped. Call the developer.
- **The shop or the admin won't load:** call the developer (runbook: incident).
- **A change in the Audit log that nobody made,** or a user you don't recognise: **Disable** that user on **Users & roles** straight away, then call the developer (runbook: incident). If customers' personal data may have been seen, you may need to tell the PDPC within 3 days.
- **Someone leaves, or a password or key may have leaked:** disable their account, and call the developer to change the keys (runbooks: staff on- and offboarding, key rotation).
- **A sale or a loss was recorded by mistake:** **Undo sale** or **Restore lost coral** on the coral.
- **Stock doesn't match the shelf:** a **Count correction** on Inventory; **History** shows who changed what.
