# Daily tasks

For everyone who works in the admin. Each task says where to go, what to press and what you should see. Words in **bold** are the words on the screen.

## Signing in

1. Open the admin's sign-in page and enter your **Email** and **Password**, then **Sign in**.
2. If you use two-factor login, enter the **Code from your authenticator app** and press **Verify**.
3. You land on the **Overview**. Its **Needs attention** list shows what is waiting today (orders to prepare, collections, low stock). Each line opens its list.

On a phone or an iPad held upright, the menu is along the bottom: **Overview**, **Orders**, **Livestock**, then **More** for everything else (Products, Inventory, Help and the rest).

![The sign-in page on a phone](../design/admin-rev4/sign-in-phone.jpg)

## Adding a coral

Each coral is a single piece with its own ID, for example `CF-SPS-0142`. The ID is given when you save, from the coral's category (SPS, LPS or SFT), and it never changes.

1. Press **New coral** at the top of any admin page.
2. Under **1. Photos**, press **Take photos** to use the camera, or **Choose from library**. Up to 8. They upload while you carry on. Photos are never recoloured or cropped, so take them under the light you want shoppers to see.
3. Under **2. Species**, type part of the name, for example "fox flame", and pick it from the list. If it isn't there, press **New species** and fill in its details once; every coral of that species then shares them.
4. Under **3. Price and details**, enter the **Price (S$)**, and if you like the **Approximate size** and **Notes for this piece** (notes are shown on the shop).
5. Press **Publish now** to put it on sale, or **Save as draft** to finish later. Publishing needs at least one photo. Staff can publish new corals, with the price they set, unless the Owner has turned off **Publish** for Staff; then **Publish now** isn't there, so press **Save as draft** and the Owner publishes it. Once a coral has been on sale, only the Owner (or Staff with **Change prices**) can change its price.
6. You land on the coral's page, with its new ID.

![New coral on an iPad](../design/phase3/new-coral-ipad.jpg)

There is a screen recording of these steps on an iPad in the docs folder: [adding a coral](../design/phase3/new-coral-ipad.webm).

To list another piece of the same species, open a coral and press **Duplicate as new coral**: same species, new photos, a new ID, as a draft.

## Marking a coral sold in store

When a customer buys a coral at the counter:

1. **Livestock**, find the coral (search by its ID or name), and open it.
2. Press **Mark sold in store**.
3. Check the **Price paid (S$)**. If the Owner lets you change prices, change it when the customer paid a different price; otherwise it is the listed price, and the Owner records a different one. Add a **Note** if useful.
4. Press **Mark sold**. It comes off the shop straight away.

Only the Owner can undo this. If you marked the wrong coral, tell the Owner; they press **Undo sale** and it goes back on sale with the same ID.

![Mark sold in store on a phone](../design/phase3/mark-sold-confirm-phone.jpg)

If a coral shows "In checkout CF-…" (an order number), a shopper is paying for it right now. It can't be changed until the checkout ends (at most 15 minutes).

## Taking a coral off sale

For a coral that is being held, in quarantine, has died, or isn't for sale:

1. Open the coral and press **Mark unavailable**.
2. Choose the **Reason**: **Hold for a customer**, **Quarantine**, **Lost (died)** or **Not for sale**.
3. Press **Mark unavailable**.

To put it back, press **Make available**. "Lost" can only be reversed by the Owner (**Restore lost coral**).

## Selling a counted product in store

Dry goods, and fish or inverts sold by quantity, are counted rather than listed one by one.

1. **Inventory**, find the product and size, and press **Adjust**.
2. **Reason:** **In-store sale**.
3. **Quantity**. If the Owner lets you change prices, also the **Price paid (S$)** (leave it blank for the list price); otherwise the sale is recorded at the list price, and the Owner records a different one.
4. Press **Save**. The stock goes down and the sale goes into the history (the till sheet).

## Preparing and handing over orders

Paid online orders wait under **Orders > To fulfil**. **Today's collections** and **Today's deliveries** show what is due today.

![The orders list on an iPad](../design/phase6/2-orders-list-ipad.jpg)

1. Open the order. The top shows the payment, the fulfilment step and whether it is a collection or a delivery.
2. Press **Mark preparing** and confirm.
3. Press **Print packing slip** if you want a paper copy to pack from.
4. When it is packed:
   - **Collection:** press **Mark ready for collection**. The customer gets an email saying it is ready. When they pick it up, press **Mark collected**.
   - **Delivery:** press **Mark out for delivery** when it leaves. The customer gets an email. When it arrives, press **Mark delivered**.
5. To skip the customer's email at a step (for example you already told them on WhatsApp), tick **Don't email the customer** in the dialog before confirming.

Each step goes one at a time, in order. Write anything others should know under **Add note** (staff only, never shown to the customer).

![An order on a phone](../design/phase6/3-order-detail-phone.jpg)

If an order shows **Needs review** (for example it was paid twice, or paid after the hold ended), don't prepare it: the Owner decides what happens. A paid order is cancelled by the Owner too.

## Counting stock

When you count a shelf:

1. **Inventory**, find the size, and press **Adjust**.
2. **Reason:** **Count correction**.
3. **Counted number:** what is on the shelf. The difference is recorded for you.
4. Press **Save**. If the number matches, nothing changes.

![Count correction on an iPad](../design/phase3-part2/adjust-count-ipad.jpg)

The **Low** and **Out** filters on Inventory show what needs reordering. The Overview shows the low-stock count too.

## Receiving a delivery

1. **Inventory**, then **Receive stock**.
2. **Search sizes** by product, size or SKU, and tap each size that arrived to add it.
3. Enter the **Quantity received** for each.
4. Add a **Reference**, for example the supplier's invoice number, and a **Note** if useful.
5. Press **Receive**. All the sizes go up together, under one reference.

![Receive stock on an iPad](../design/phase3-part2/receive-ipad.jpg)

There is a screen recording on an iPad in the docs folder: [receiving a delivery, then counting a size](../design/phase3-part2/receive-and-count-ipad.webm).

## Exporting a sheet for the tank count or the till

- **Tank count:** **Livestock**, switch to **Table view**, set the filters you want (for example the Available tab and a category), then **Export to Excel**. The file has exactly the rows on screen, plus a sheet saying how it was filtered.
- **The till:** **Inventory**, then **History**, filter the **Date** column to the days you want (and **Type** to in-store sales, if you like), then **Export to Excel**. It lists every stock change, including in-store sales with the price paid, to check against the till.

![The livestock table](../design/phase3/livestock-table-desktop.jpg)

![Stock history with in-store sales](../design/phase3-part2/history-sales-desktop.jpg)

## If something looks wrong

- **A message says "Something went wrong":** reload the page and check whether the change was made (the history shows it) before trying again. Don't press the button over and over.
- **A coral or stock number doesn't match the shelf:** count it and save a **Count correction**; for a coral, tell the Owner.
- **A customer says they paid but the order isn't paid:** don't hand anything over yet. Tell the Owner, who checks it in HitPay.
- **A page won't load, or the same error keeps coming back:** tell the Owner, who calls the developer. Note what you were doing and the time.
