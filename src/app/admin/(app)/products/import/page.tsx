import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, Download } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { requirePermission } from "@/modules/auth/session";
import { canImport, MAX_ROWS } from "@/modules/catalog/import";
import { ImportForm } from "./ImportForm";

export const metadata: Metadata = { title: "Import products" };

const TEMPLATE = "/templates/products-import-template.csv";

/** Plain notes on each column, beside the template (the template itself has only the header and three example rows). */
const NOTES: [string, string][] = [
  [
    "category path",
    "The category's names from the Categories page, top first, with › or > between them: a group on its own, like Equipment, or a group and its sub-category, like Equipment > Lighting. Corals are added on the Livestock page.",
  ],
  ["name", "The product's name, up to 100 characters."],
  ["brand", "A brand already on the Brands page, or empty for none. A brand that isn't there is an error; it isn't added for you."],
  ["size", "Empty for a product with one size (it is called Standard). Rows with the same category, name and brand are one product with several sizes."],
  ["sku", "Optional. Leave it empty and one is made from the name and size."],
  ["price", "In S$, like 12.90 or 12."],
  ["compare at", "Optional. The size's compare-at price in S$, as in the product editor."],
  ["stock", "How many you have now, a whole number (empty is 0). It is recorded as opening stock."],
  ["low stock at", "Optional. The size's low-stock number (empty is 0)."],
  ["description", "Plain text. Give it on the product's first row, or the same on each of its rows."],
  ["livestock", "yes or no. Empty follows the category. Livestock asks shoppers to accept the livestock terms at checkout."],
  [
    "outlet",
    "Optional, and the column itself can be left out. The open outlet the opening stock is at, by its name or short name, like Changi Road or Yishun. Empty puts it at the first outlet in Settings → Outlets.",
  ],
];

export default async function ImportProductsPage() {
  const actor = await requirePermission("catalog.edit");
  const allowed = await canImport(actor);
  return (
    <div className="mx-auto max-w-[1080px]">
      <Link href="/admin/products" className="inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Products
      </Link>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Import products</h1>
      <p className="mt-1 max-w-[70ch] text-fg-2">
        Add equipment, additives and other counted products from a spreadsheet. Each one is saved as a draft with its opening stock, ready to check and publish.
        Products already in the catalogue are never changed.
      </p>

      {!allowed ? (
        <Alert tone="info" className="mt-5">
          You don&apos;t have permission to import products.
        </Alert>
      ) : (
        <>
          <Card className="mt-5 p-5" aria-labelledby="import-how">
            <h2 id="import-how" className="text-[17px] font-semibold">
              How to fill the file
            </h2>
            <p className="mt-1 text-fg-2">
              Start from the template, keep its header row, and save it from Excel as <span className="text-fg">CSV UTF-8 (Comma delimited)</span>. Up to{" "}
              {MAX_ROWS.toLocaleString("en-SG")} rows and 1 MB. The example rows use test categories and brands; replace them with your own.
            </p>
            <a
              href={TEMPLATE}
              download
              className="mt-3 inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
            >
              <Download className="size-4" aria-hidden />
              Download the template
            </a>
            <dl className="mt-4 grid gap-x-6 gap-y-2 text-[14px] sm:grid-cols-[max-content_1fr]">
              {NOTES.map(([col, note]) => (
                <div key={col} className="contents">
                  <dt className="font-semibold text-fg">{col}</dt>
                  <dd className="mb-1 text-fg-2 sm:mb-0">{note}</dd>
                </div>
              ))}
            </dl>
          </Card>
          <ImportForm />
        </>
      )}
    </div>
  );
}
