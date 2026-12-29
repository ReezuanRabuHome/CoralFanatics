"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState, useSyncExternalStore } from "react";
import { Plus } from "lucide-react";
import { PhotoPicker } from "@/components/admin/PhotoPicker";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseDollars } from "@/lib/money";
import { createProductAction, deleteProductSizeAction, setInventoryModelAction, updateProductAction } from "@/modules/catalog/actions";
import { NewBrandDialog } from "./NewBrandDialog";
import { CareFields, DescriptionFields, type Care, type Spec } from "./ProductDetailsFields";
import { DangerZone } from "./DangerZone";
import { ProductPhotos } from "./ProductPhotos";
import { HistoryList, VisibilityPanel } from "./ProductStatusPanel";
import {
  canChooseUnique,
  type BrandChoice,
  type CategoryChoice,
  type EditorCan,
  type EditorHistory,
  type EditorPhoto,
  type EditorProduct,
  type EditorVariant,
} from "./types";
import { blankRow, rowsFrom, VariantRows, type Row } from "./VariantRows";
import { ACTION_FAILED } from "@/lib/action-failed";
import { missingNote, type InboxPick } from "@/modules/media/inbox-rules";

const selectClass = "h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none disabled:opacity-50";
/** Options collapse plain spaces, so each level of the category tree is indented with non-breaking spaces. */
const INDENT = String.fromCharCode(160, 160);
const WHOLE = /^\d{1,7}$/;

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {hint && <p className="mt-0.5 text-[13px] text-fg-2">{hint}</p>}
      </CardHeader>
      <div className="p-4 sm:p-5">{children}</div>
    </Card>
  );
}

/** Reads the sizes the way the server wants them, or says which one is wrong. */
function sizesInput(rows: Row[], openingOutletId: string): { variants: Record<string, unknown>[] } | { error: string } {
  const variants: Record<string, unknown>[] = [];
  for (const [i, r] of rows.entries()) {
    const n = `Size ${i + 1}: `;
    const price = parseDollars(r.price);
    // One size needs no name: the shop doesn't show it then, so it's saved as "Standard" (22 Dec, simpler adding).
    const name = r.name.trim() || (rows.length === 1 ? "Standard" : "");
    if (!name) return { error: `${n}give the size a name.` };
    if (price === null) return { error: `${n}enter the price in dollars, e.g. 85 or 85.50.` };
    const compare = r.compare.trim() ? parseDollars(r.compare) : null;
    if (r.compare.trim() && compare === null) return { error: `${n}enter the compare-at price in dollars, or leave it blank.` };
    if (r.threshold.trim() && !WHOLE.test(r.threshold.trim())) return { error: `${n}the low-stock number is a whole number.` };
    if (!r.id && r.opening.trim() && !WHOLE.test(r.opening.trim())) return { error: `${n}opening stock is a whole number.` };
    variants.push({
      ...(r.id ? { id: r.id } : {}),
      name,
      sku: r.sku.trim() || undefined,
      priceCents: price,
      compareAtPriceCents: compare,
      lowStockThreshold: Number(r.threshold.trim() || 0),
      ...(r.id ? {} : { openingStock: Number(r.opening.trim() || 0), ...(openingOutletId ? { openingOutletId } : {}) }),
      archived: r.archived,
    });
  }
  return { variants };
}

/**
 * The product editor: one page, sections in the order the shop works through them. New products are created
 * here; saved ones are edited here. Photos of a saved product, and status changes, save as soon as they're made.
 */
export function ProductForm({
  product,
  variants = [],
  photos = [],
  history = [],
  categories,
  categoryHasCode = false,
  brands: initialBrands,
  can,
  outlets = [],
  inbox,
}: {
  product?: EditorProduct;
  variants?: EditorVariant[];
  photos?: EditorPhoto[];
  history?: EditorHistory[];
  categories: CategoryChoice[];
  /** The product's category, or one above it, has an ID code (so it can be sold as unique pieces). */
  categoryHasCode?: boolean;
  brands: BrandChoice[];
  can: EditorCan;
  /** The open outlets: a new size's opening stock goes to the one chosen (the first by default). */
  outlets?: { id: string; name: string }[];
  /** A new product opened from the Photo inbox: its photos start in place, and Save and next goes back there. */
  inbox?: InboxPick;
}) {
  const router = useRouter();
  // Set once React has taken over the page, so the journeys never click a button that does nothing yet.
  const ready = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [name, setName] = useState(product?.name ?? "");
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? "");
  const [brandId, setBrandId] = useState(product?.brandId ?? "");
  const [brands, setBrands] = useState(initialBrands);
  const [brandOpen, setBrandOpen] = useState(false);
  const [livestock, setLivestock] = useState(product?.isLivestock ?? false);
  const [rows, setRows] = useState<Row[]>(() => (variants.length ? rowsFrom(variants) : [blankRow()]));
  const [openingOutletId, setOpeningOutletId] = useState(outlets[0]?.id ?? "");
  const [care, setCare] = useState<Care>(product?.careProfile ?? {});
  const [description, setDescription] = useState(product?.description ?? "");
  const [highlights, setHighlights] = useState((product?.highlights ?? []).join("\n"));
  const [specs, setSpecs] = useState<Spec[]>(product?.specs ?? []);
  const [maxPerOrder, setMaxPerOrder] = useState(product?.maxPerOrder ? String(product.maxPerOrder) : "");
  const [collectionOnly, setCollectionOnly] = useState(product?.collectionOnly ?? false);
  const [preOrder, setPreOrder] = useState(product?.preOrder ?? false);
  const [preOrderWait, setPreOrderWait] = useState(product?.preOrderWait ?? "");
  const [uploads, setUploads] = useState<{ ids: string[]; busy: boolean }>({ ids: [], busy: false });
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [dirty, setDirty] = useState(false);
  const onPhotos = useCallback((ids: string[], b: boolean) => setUploads({ ids, busy: b }), []);

  // When the saved sizes change on the server (after a save), show the saved rows, with their new IDs and stock.
  const sig = JSON.stringify(variants);
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    setSeen(sig);
    setRows(variants.length ? rowsFrom(variants) : [blankRow()]);
    setDirty(false);
  }

  const priceLocked = !!product?.firstPublishedAt && !can.price;
  const editRows = (next: Row[]) => (setRows(next), setDirty(true));

  /** Deletes one saved size for good (the service checks the rules again); the saved rows come back from the server. */
  async function deleteSize(variantId: string): Promise<string | null> {
    const r = await deleteProductSizeAction({ productId: product!.id, variantId });
    if (!r.ok) return r.error;
    router.refresh();
    return null;
  }

  function chooseCategory(id: string) {
    setCategoryId(id);
    const c = categories.find((x) => x.id === id);
    if (c) setLivestock(c.isLivestock);
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const next = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "next";
    setError(undefined);
    setSaved(undefined);
    if (!name.trim()) return setError("Enter the product name.");
    if (!categoryId) return setError("Choose a category.");
    const sizes = sizesInput(rows, openingOutletId);
    if ("error" in sizes) return setError(sizes.error);
    const max = maxPerOrder.trim();
    if (max && !/^\d{1,3}$/.test(max)) return setError("The per-order limit is a whole number, or leave it blank.");
    if (preOrder && !livestock && !preOrderWait.trim()) return setError("Say how long the pre-order wait usually is, e.g. usually 2–3 weeks.");
    const careProfile = livestock ? Object.fromEntries(Object.entries(care).filter(([, v]) => v !== undefined && v !== "")) : null;
    const input = {
      name,
      categoryId,
      brandId: brandId || null,
      isLivestock: livestock,
      maxPerOrder: max ? Number(max) : null,
      collectionOnly,
      preOrder: preOrder && !livestock,
      preOrderWait: preOrder && !livestock ? preOrderWait.trim() : "",
      careProfile,
      description,
      highlights: highlights
        .split("\n")
        .map((h) => h.trim())
        .filter(Boolean),
      specs: specs.map((s) => ({ label: s.label.trim(), value: s.value.trim() })).filter((s) => s.label || s.value),
      variants: sizes.variants,
    };
    setBusy(true);
    try {
      const r = product ? await updateProductAction({ id: product.id, ...input }) : await createProductAction({ ...input, uploadIds: uploads.ids });
      if (!r.ok) return setError(r.error);
      if (!product) return router.push(next ? "/admin/inbox?saved=product" : `/admin/products/${(r as unknown as { id: string }).id}`);
      setSaved(["Saved.", ...((r as unknown as { notes?: string[] }).notes ?? [])]);
      setDirty(false);
      router.refresh();
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 space-y-6">
      <form
        data-hydrates
        data-ready={ready ? "true" : undefined}
        onSubmit={save}
        noValidate
        className="space-y-6"
        onChange={(e) => !(e.target as HTMLElement).closest("[data-no-dirty], [role=dialog]") && setDirty(true)}
        aria-label={product ? "Edit product" : "New product"}
      >
        <div aria-live="polite" className="space-y-3">
          {error && <Alert>{error}</Alert>}
          {inbox && inbox.missing > 0 && <Alert tone="info">{missingNote(inbox.missing)}</Alert>}
          {saved && (
            <Alert tone="success" role="status">
              {saved.map((s) => (
                <p key={s}>{s}</p>
              ))}
            </Alert>
          )}
        </div>

        <Section title="Basics">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor="p-name">Product name</Label>
              <Input id="p-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ocellaris Clownfish" />
            </div>
            <div>
              <Label htmlFor="p-category">Category</Label>
              <select id="p-category" value={categoryId} onChange={(e) => chooseCategory(e.target.value)} className={selectClass}>
                <option value="" disabled>
                  Choose a category
                </option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {INDENT.repeat(Math.max(0, c.depth - 1))}
                    {c.label}
                    {c.hidden ? " (hidden)" : ""}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[13px] text-fg-2">Corals are listed one by one on the Livestock page.</p>
            </div>
            <div>
              <Label htmlFor="p-brand">Brand</Label>
              <div className="flex gap-2">
                <select id="p-brand" value={brandId} onChange={(e) => setBrandId(e.target.value)} className={selectClass}>
                  <option value="">No brand</option>
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <Button type="button" variant="outline" className="h-11 shrink-0" onClick={() => setBrandOpen(true)}>
                  <Plus aria-hidden />
                  New brand
                </Button>
              </div>
            </div>
            <label className="flex min-h-11 items-center gap-3 sm:col-span-2">
              <input type="checkbox" checked={livestock} onChange={(e) => setLivestock(e.target.checked)} className="size-5 accent-[var(--color-accent)]" />
              <span>
                This is livestock
                <span className="block text-[13px] text-fg-2">
                  Fish and invertebrates: shows care details, limits delivery and can use representative photos.
                </span>
              </span>
            </label>
          </div>
        </Section>

        <Section title="Photos" hint={product ? undefined : "The first photo is the main photo. You can mark photos as representative after saving."}>
          {product ? (
            <div data-no-dirty>
              <ProductPhotos productId={product.id} photos={photos} livestock={product.isLivestock} editable />
            </div>
          ) : (
            <div data-no-dirty>
              <PhotoPicker max={8} onChange={onPhotos} initial={inbox?.photos} />
            </div>
          )}
        </Section>

        <Section title="Sizes and options" hint="Most products have one size. Add more for different pack sizes or fish sizes.">
          <VariantRows
            rows={rows}
            onChange={editRows}
            productName={name}
            priceLocked={priceLocked}
            canAdd={!priceLocked}
            onDeleteSize={product && can.delete ? deleteSize : undefined}
            dirty={dirty}
          />
          {outlets.length > 1 && rows.some((r) => !r.id) && (
            <div className="mt-4 max-w-sm">
              <Label htmlFor="opening-outlet">Opening stock goes to</Label>
              <select id="opening-outlet" className={selectClass} value={openingOutletId} onChange={(e) => setOpeningOutletId(e.target.value)}>
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[13px] text-fg-2">For new sizes. Stock at other outlets is received or moved on the Inventory page.</p>
            </div>
          )}
        </Section>

        {livestock && (
          <Section title="Care" hint="Shown on the shop's page for this animal.">
            <CareFields care={care} onChange={setCare} />
          </Section>
        )}

        <Section title="Description, highlights and specifications">
          <DescriptionFields
            description={description}
            highlights={highlights}
            specs={specs}
            onDescription={setDescription}
            onHighlights={setHighlights}
            onSpecs={(s) => (setSpecs(s), setDirty(true))}
          />
        </Section>

        <Section title="Fulfilment">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="p-max">Most per order</Label>
              <Input
                id="p-max"
                value={maxPerOrder}
                inputMode="numeric"
                placeholder="No limit"
                className="tabular"
                onChange={(e) => setMaxPerOrder(e.target.value)}
              />
            </div>
            <label className="flex min-h-11 items-center gap-3 self-end">
              <input
                type="checkbox"
                checked={collectionOnly}
                onChange={(e) => setCollectionOnly(e.target.checked)}
                className="size-5 accent-[var(--color-accent)]"
              />
              <span>Collection only (no delivery)</span>
            </label>
          </div>
          {!livestock && product?.inventoryModel !== "SPECIMEN" && (
            <div className="mt-5 space-y-3 border-t border-line pt-5">
              <label className="flex min-h-11 items-start gap-3">
                <input
                  type="checkbox"
                  checked={preOrder}
                  onChange={(e) => setPreOrder(e.target.checked)}
                  className="mt-0.5 size-5 accent-[var(--color-accent)]"
                  aria-describedby="p-preorder-hint"
                />
                <span>
                  <span className="font-semibold">Pre-order</span>
                  <span id="p-preorder-hint" className="block text-[13px] text-fg-2">
                    Ordered in for each customer, for items too big to keep in the shop. No stock is kept: it can always be ordered, and the whole order waits
                    until it arrives. Customers can&apos;t cancel once they&apos;ve paid.
                  </span>
                </span>
              </label>
              {preOrder && (
                <div className="max-w-md">
                  <Label htmlFor="p-preorder-wait">Expected wait</Label>
                  <Input
                    id="p-preorder-wait"
                    value={preOrderWait}
                    maxLength={60}
                    placeholder="e.g. usually 2–3 weeks"
                    aria-describedby="p-preorder-wait-hint"
                    onChange={(e) => setPreOrderWait(e.target.value)}
                  />
                  <p id="p-preorder-wait-hint" className="mt-1.5 text-[13px] text-fg-2">
                    Shown to shoppers on the item, in the bag and at checkout.
                  </p>
                </div>
              )}
            </div>
          )}
        </Section>

        <div className="flex flex-wrap items-center gap-3">
          {inbox && !product && (
            <Button type="submit" value="next" size="lg" disabled={busy || switching || uploads.busy}>
              Save and next
            </Button>
          )}
          <Button type="submit" variant={inbox && !product ? "outline" : "primary"} size="lg" disabled={busy || switching || uploads.busy}>
            {busy ? "Saving…" : product ? "Save changes" : "Create product"}
          </Button>
          {uploads.busy && <p className="text-[13px] text-fg-2">Waiting for photos to finish uploading…</p>}
          {!product && (
            <p className="text-[13px] text-fg-2">
              It starts as a draft. Publish it from its page.{inbox ? " Save and next goes back to the photo inbox." : ""}
            </p>
          )}
        </div>
      </form>

      {product && (
        <>
          <Section title="Visibility">
            <VisibilityPanel product={product} can={can} dirty={dirty} />
            {canChooseUnique(product, categoryHasCode) && (
              <Button
                type="button"
                variant="ghost"
                className="mt-4 h-11"
                disabled={busy || switching}
                onClick={async () => {
                  setSwitching(true);
                  setError(undefined);
                  try {
                    const r = await setInventoryModelAction({ id: product.id, model: "SPECIMEN" });
                    if (!r.ok) return setError(r.error);
                    // Unique species are managed on their own page; this product page no longer exists.
                    router.push(`/admin/species/${product.id}?changed=unique`);
                  } catch {
                    setError(ACTION_FAILED);
                  } finally {
                    setSwitching(false);
                  }
                }}
              >
                Sell as unique pieces
              </Button>
            )}
          </Section>
          <Section title="History">
            <HistoryList history={history} />
          </Section>
          {can.delete && <DangerZone product={product} dirty={dirty} />}
        </>
      )}

      <NewBrandDialog
        open={brandOpen}
        onOpenChange={setBrandOpen}
        onCreated={(b) => {
          setBrands((l) => [...l, b].sort((a, c) => a.name.localeCompare(c.name)));
          setBrandId(b.id);
          setDirty(true);
          setBrandOpen(false);
        }}
      />
    </div>
  );
}
