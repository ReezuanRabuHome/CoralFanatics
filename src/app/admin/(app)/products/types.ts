/** What the product editor screens pass around. Plain data, safe to send to the browser. */

export type CategoryChoice = { id: string; label: string; depth: number; hidden: boolean; isLivestock: boolean };
export type BrandChoice = { id: string; name: string };

export type EditorVariant = {
  id: string;
  name: string;
  sku: string;
  priceCents: number;
  compareAtPriceCents: number | null;
  lowStockThreshold: number;
  archived: boolean;
  onHand: number;
  reserved: number;
  hasHistory: boolean;
  skuLocked: boolean;
  /** Why this size can't be deleted (ordered, held, the last one), or null. */
  deleteBlock: string | null;
};

export type EditorPhoto = { id: string; r2KeyBase: string; altText: string; isPrimary: boolean; isRepresentative: boolean };

export type EditorProduct = {
  id: string;
  name: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  categoryId: string;
  brandId: string | null;
  isLivestock: boolean;
  inventoryModel: "QUANTITY" | "SPECIMEN";
  maxPerOrder: number | null;
  collectionOnly: boolean;
  /** Ordered in for each customer, never stocked (pre-order design). */
  preOrder: boolean;
  preOrderWait: string | null;
  careProfile: Record<string, string | boolean | undefined> | null;
  description: string;
  highlights: string[];
  specs: { label: string; value: string }[];
  firstPublishedAt: Date | null;
  updatedAt: Date;
  /** Why it can't be deleted (ordered, held), or null. */
  deleteBlock: string | null;
};

export type EditorHistory = { id: string; action: string; at: Date; actorName: string | null; before: unknown; after: unknown };

/** What this person may do. The server checks every one again. */
export type EditorCan = { publish: boolean; archive: boolean; price: boolean; delete: boolean };

/**
 * Livestock whose category (or one above it) has an ID code can be sold as unique pieces. `hasCode` is worked
 * out on the server from the category tree; the server checks it again when the type changes.
 */
export const canChooseUnique = (p: Pick<EditorProduct, "isLivestock">, hasCode: boolean) => hasCode && p.isLivestock;

export const dollars = (c: number) => (c / 100).toFixed(2);
