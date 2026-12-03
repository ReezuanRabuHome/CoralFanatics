# Catalogue import kit

You can start writing down the shop's products now, before the website's server is set up. When the admin is running, the Owner uploads the finished sheet under **Products > Import** and every product appears at once.

This kit is for counted products: equipment, additives, food, and fish or invertebrates you sell by quantity. Corals are different. Each coral is one piece with its own ID and its own photos, so corals are added one by one in the admin. See [corals-guide.md](corals-guide.md) for what to get ready for them.

## What is in the kit

- `products-template.xlsx`: the sheet to fill in. The **Products** tab is the sheet itself. The **How to fill this in** tab explains every column.
- `products-template.csv`: the same sheet as a plain CSV file, for Google Sheets or Numbers.
- `corals-guide.md`: what to prepare for each coral, and how to photograph it.

## Before you start

**Brands.** The import only uses brands that are already in the admin. It doesn't add new ones. Keep a list of every brand you type in the sheet, spelt the same way each time. Once the admin is running, add those brands on the **Brands** page first, then import.

**Categories.** A new shop starts with these categories for products:

- Equipment
- Additives
- Marine life > Fish
- Marine life > Invertebrates

Type them exactly like that in the **category path** column. If you want more detail, for example Equipment > Pumps, the Owner adds that sub-category on the **Categories** page before importing. Then you can use it in the sheet.

## Filling in the sheet

Open `products-template.xlsx` and go to the **Products** tab. The rows that start with "EXAMPLE –" show how it works. Delete them before you import. Keep the first row (the column names) exactly as it is.

**One row is one size.** A product with one size has one row. Leave **size** empty and the size is called "Standard". A product sold in 500 ml and 1 L has two rows, with the same category, name and brand on each. Only the size, price and stock change from row to row. A product can have up to 20 sizes.

**Prices are in Singapore dollars.** Type 24.90 for S$24.90. Don't type cents (2490 would be S$2,490.00). S$24.90 and 24 are fine too. A comma for decimals (24,90) is refused.

**Compare at** is optional. It is the usual price, shown crossed out next to a lower price. Leave it empty for most products.

**Stock** is how many you have on the shelf today. Empty means 0. Count close to the day you import, or correct the numbers in the admin afterwards with a count.

**Low stock at** is the number at which the admin warns you that a size is running low. Empty means 0.

**SKU** is your own code for a size. You can leave it empty and the admin makes one from the name and size. Each SKU must be different.

**Description** is plain text. Put it on the product's first row. If you copy it onto the other rows, it must be exactly the same.

**Livestock** is yes or no. Leave it empty and it follows the category: Marine life is livestock, Equipment and Additives are not. Shoppers buying livestock are asked to accept the livestock terms at checkout.

**Outlet** is where that size's stock is: Changi Road or Yishun (the names in **Settings > Outlets**). Leave it empty and the stock goes to the first outlet in that list, which is Changi Road today.

## Stock at both outlets

Each row puts its stock at one outlet only. You can't list the same size twice to split it between Changi Road and Yishun: the import refuses a size that appears twice.

So for a size you keep at both outlets, put the larger outlet's count in the sheet. After the import, add the other outlet's stock in the admin: **Inventory**, then **Receive stock**, choose the outlet under **Arrived at**, and add the size with its quantity. Write "Opening stock" as the reference.

## Saving the file for the import

The import reads CSV files, not Excel files. When the sheet is ready:

1. Open the **Products** tab.
2. In Excel, choose **File > Save As**, and pick **CSV UTF-8 (Comma delimited)** as the type. In Google Sheets, choose **File > Download > Comma-separated values**.
3. Keep the `.xlsx` too. It is easier to fix and save again if a row needs changing.

A file can have up to 2,000 rows and be up to 1 MB. For a bigger catalogue, split it into two or more files and import them one after the other.

## What happens when you import

Only the Owner can import, or Staff the Owner has given **Change prices**, because the sheet sets prices.

1. In the admin, go to **Products > Import** and choose the CSV file.
2. The admin checks every row first and shows what each one will become: a new product, a new size of a product above it, or an error with the reason and the line number.
3. Nothing is saved while any row has an error. Fix those rows in your sheet, save it as CSV again, and choose the file again.
4. When every row is right, press **Import**. All the products are saved together, or none of them.

The import only adds new products. It never changes a product that is already in the admin. If a product's name is already in that category, the row is refused; add the new size in the product's editor instead.

## After the import: photos, then publish

Every imported product is saved as a **draft**. Shoppers can't see drafts.

The sheet has no photos. For each product:

1. Open it from **Products** (the drafts are listed there).
2. Add its photos and check the details.
3. Publish it. A product needs at least one photo before it can be published.

You can also tick several products on the **Products** list and press **Publish** for them all, once each one has a photo.

Use real photos of the products. For dry goods, the brand's own product photos can be used only with the brand's or distributor's permission. For fish and invertebrates, a photo that isn't of the exact animal sold must be marked as representative; the shop then labels it "Representative photo".

## What the import can't do

- Add corals. They are entered one by one (see [corals-guide.md](corals-guide.md)).
- Add photos. Photos are added to each product in the admin.
- Add brands or categories. Add them in the admin first.
- Put one size's stock at both outlets. Add the second outlet's stock afterwards with **Receive stock**.
- Change products already in the admin, such as a price update. Use the product editor for that.
- Read an Excel file directly. Save it as CSV first.

## For the developer

The two template files are made by `npm run catalogue:kit` (`scripts/build-catalogue-kit.mjs`) from one list of columns and example rows. Run it again after changing that list. `tests/integration/catalogue-kit.test.ts` checks that the template's columns are the importer's, and that its example rows preview and import with no errors on a fresh shop once "Example brand" is added.
