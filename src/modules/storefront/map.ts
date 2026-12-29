/**
 * Maps database rows to the shop's view types (types.ts). Pure functions with no database access, so
 * they are unit-tested directly and the link helpers at the end can be used by client components.
 */
import type { Prisma } from "@/generated/prisma/client";
import { coralCopyFor } from "@/config/coral-copy";
import { parseDescription } from "@/modules/catalog/description";
import type { CareFacts, OutletRef, PhotoRef, ProductView, Section, SpecimenView } from "./types";

// ── What the data layer loads ──

const imageSelect = {
  r2KeyBase: true,
  width: true,
  height: true,
  altText: true,
  dominantColour: true,
  blurDataUrl: true,
  isRepresentative: true,
} satisfies Prisma.ProductImageSelect;
const imageOrder = [{ sortOrder: "asc" }, { createdAt: "asc" }] satisfies Prisma.ProductImageOrderByWithRelationInput[];

/** How many photos a list loads per item: the main one, and a second one cards crossfade to (livelier look, part D). */
export const LIST_PHOTOS = 2;

/** A coral with its species and its first `photos` photos. */
export const specimenInclude = (photos: number) =>
  ({
    product: { select: { slug: true, name: true, scientificName: true, categoryId: true, careProfile: true, colourTags: true, descriptionJson: true } },
    outlet: { select: { shortName: true, slug: true, sortOrder: true } },
    images: { select: imageSelect, orderBy: imageOrder, take: photos },
  }) satisfies Prisma.SpecimenInclude;
export type SpecimenRow = Prisma.SpecimenGetPayload<{ include: ReturnType<typeof specimenInclude> }>;

/** A counted product with its brand, its active sizes and their stock, and its first `photos` photos. */
export const productInclude = (photos: number) =>
  ({
    brand: { select: { name: true } },
    variants: {
      where: { status: "ACTIVE" },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        priceCents: true,
        // Open outlets only: stock at a closed outlet isn't for sale until staff move it (outlets design).
        inventoryItems: {
          where: { outlet: { active: true } },
          select: { onHand: true, reserved: true, lowStockThreshold: true, outlet: { select: { shortName: true, slug: true, sortOrder: true } } },
        },
      },
    },
    images: { select: imageSelect, orderBy: imageOrder, take: photos },
  }) satisfies Prisma.ProductInclude;
export type ProductRow = Prisma.ProductGetPayload<{ include: ReturnType<typeof productInclude> }>;
type ImageRow = SpecimenRow["images"][number];

// ── Categories ──

export type CategoryNode = {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  status: "ACTIVE" | "HIDDEN";
  specimenCode: string | null;
  description: string | null;
  sortOrder: number;
};
export type CategoryTree = ReturnType<typeof categoryTree>;

const bySortOrder = (a: CategoryNode, b: CategoryNode) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);

/**
 * The category tree, read once per request (it is small). Groups are found by their slugs, which a
 * rename never changes: corals, marine-life (with fish and invertebrates), equipment and additives.
 */
export function categoryTree(rows: CategoryNode[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const children = new Map<string, CategoryNode[]>();
  for (const r of rows) if (r.parentId) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);
  const top = (slug: string) => rows.find((r) => r.parentId === null && r.slug === slug);
  const childOf = (parent: CategoryNode | undefined, slug: string) => (parent ? children.get(parent.id)?.find((c) => c.slug === slug) : undefined);

  /** The category and its ancestors, from itself up to its group. */
  function chain(id: string): CategoryNode[] {
    const out: CategoryNode[] = [];
    for (let c = byId.get(id); c && !out.includes(c); c = c.parentId ? byId.get(c.parentId) : undefined) out.push(c);
    return out;
  }
  /** The category and everything below it. */
  function subtree(id: string): string[] {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const c of children.get(out[i]!) ?? []) if (!out.includes(c.id)) out.push(c.id);
    return out;
  }

  return {
    get: (id: string) => byId.get(id),
    /** The categories directly under this one, in the admin's order. */
    children: (id: string): CategoryNode[] => [...(children.get(id) ?? [])].sort(bySortOrder),
    subtree,
    /** Hidden itself, or under a hidden category: left out of menus and listings. */
    hidden: (id: string) => chain(id).some((c) => c.status === "HIDDEN"),
    /** The coral pages: the categories directly under Corals, in the admin's order. */
    coralTypes: (): CategoryNode[] => [...(children.get(top("corals")?.id ?? "") ?? [])].sort(bySortOrder),
    /** The coral page a category belongs to (itself, or its ancestor directly under Corals), if any. */
    coralType(id: string): CategoryNode | null {
      const c = chain(id);
      const group = c.at(-1);
      return group && group.slug === "corals" && group.parentId === null && c.length >= 2 ? c.at(-2)! : null;
    },
    /** The top-level categories (`parentId` null), in the admin's order: what a membership's coverage is chosen from. */
    roots: (): CategoryNode[] => rows.filter((r) => r.parentId === null).sort(bySortOrder),
    /** The top-level category (`parentId` null) a category sits under, or itself when it is one; null for an unknown id. */
    root(id: string): CategoryNode | null {
      const top = chain(id).at(-1);
      return top && top.parentId === null ? top : null;
    },
    /** The shop section a category belongs to, if any. */
    section(id: string): Section | null {
      const c = chain(id);
      const group = c.at(-1);
      if (!group || group.parentId !== null) return null;
      if (group.slug === "equipment" || group.slug === "additives") return group.slug;
      const sub = c.at(-2)?.slug;
      return group.slug === "marine-life" && (sub === "fish" || sub === "invertebrates") ? sub : null;
    },
    /** The category a section lists from. */
    sectionRoot(section: Section): CategoryNode | undefined {
      return section === "fish" || section === "invertebrates" ? childOf(top("marine-life"), section) : top(section);
    },
  };
}

/** The categories directly under `root` that aren't hidden, in the admin's order; none when there is no root. */
export function listedChildren(tree: CategoryTree, root: CategoryNode | undefined): CategoryNode[] {
  if (!root) return [];
  return tree.children(root.id).filter((c) => !tree.hidden(c.id));
}

// ── Values ──

const SINGAPORE_OFFSET_MS = 8 * 3_600_000; // UTC+8, no daylight saving
const DAY_MS = 86_400_000;
const singaporeDay = (d: Date) => Math.floor((d.getTime() + SINGAPORE_OFFSET_MS) / DAY_MS);

/** Calendar days in Singapore since `publishedAt`: 0 for today, 1 for yesterday. Never negative. */
export function daysListed(publishedAt: Date | null, now: Date = new Date()): number {
  return publishedAt ? Math.max(0, singaporeDay(now) - singaporeDay(publishedAt)) : 0;
}

const word = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
const asObject = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The care facts a species' care profile gives, in its own words; anything missing is left out. */
export function careFacts(profile: unknown): CareFacts {
  const p = asObject(profile);
  const facts: CareFacts = {};
  if (!p) return facts;
  const fields = [
    ["lighting", "lighting"],
    ["flow", "flow"],
    ["placement", "placement"],
    ["care", "difficulty"],
    ["growth", "growth"],
    ["temperament", "temperament"],
  ] as const;
  for (const [fact, key] of fields) {
    const w = word(p[key]);
    if (w) facts[fact] = w;
  }
  return facts;
}

/** The text of a stored description ({ text }); empty when there is none. */
export const descriptionText = (json: unknown) => word(asObject(json)?.text) ?? "";

/** Specification rows. The admin stores { label, value }; the first seed stored [label, value]. */
export function specRows(v: unknown): [string, string][] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x): [string, string][] => {
    const o = asObject(x);
    const [label, value] = Array.isArray(x) ? [x[0], x[1]] : o ? [o.label, o.value] : [];
    return word(label) && word(value) ? [[String(label), String(value)]] : [];
  });
}

export function photoRef(img: ImageRow): PhotoRef {
  return {
    keyBase: img.r2KeyBase,
    width: img.width,
    height: img.height,
    alt: img.altText,
    ...(img.dominantColour ? { dominantColour: img.dominantColour } : {}),
    ...(img.blurDataUrl ? { blurDataUrl: img.blurDataUrl } : {}),
  };
}

// ── Rows to views ──

export function toSpecimenView(row: SpecimenRow, tree: CategoryTree, now: Date = new Date()): SpecimenView {
  const type = tree.coralType(row.product.categoryId);
  const label = type ? coralCopyFor(type).label : "";
  const own = tree.get(row.product.categoryId);
  const photos = row.images.map(photoRef);
  const text = descriptionText(row.product.descriptionJson);
  return {
    code: row.code,
    speciesSlug: row.product.slug,
    species: row.product.name,
    scientificName: row.product.scientificName ?? "",
    type: type?.slug ?? "",
    typeLabel: label,
    subType: own && own.id !== type?.id ? own.name : label,
    priceCents: row.priceCents,
    status: row.status,
    sizeNote: row.sizeNote?.trim() || null,
    notes: row.specimenNotes ?? "",
    ...careFacts(row.product.careProfile),
    colours: row.product.colourTags,
    listedDaysAgo: daysListed(row.publishedAt, now),
    ...(photos[0] ? { photo: photos[0] } : {}),
    photos,
    ...(text ? { description: parseDescription(text) } : {}),
    outlet: row.outlet.shortName,
    outletSlug: row.outlet.slug,
  };
}

/** What a pre-order size reads as "left": the bag's own per-line cap, so it never sells out (pre-order design). */
export const PRE_ORDER_STOCK = 99;

export function toProductView(row: ProductRow, section: Section, tree: CategoryTree): ProductView {
  const photos = row.images.map(photoRef);
  // A pre-order keeps no stock: it can always be ordered, and it is in stock at no outlet.
  const preOrder = row.preOrder && !!row.preOrderWait;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    ...(row.brand ? { brand: row.brand.name } : {}),
    ...(row.scientificName ? { scientificName: row.scientificName } : {}),
    section,
    subCategory: tree.get(row.categoryId)?.name ?? "",
    isLivestock: row.isLivestock,
    variants: row.variants.map((v) => ({
      id: v.id,
      name: v.name,
      priceCents: v.priceCents,
      // What can be bought: the sum across open outlets of each one's on hand less what checkouts hold there.
      stock: preOrder ? PRE_ORDER_STOCK : v.inventoryItems.reduce((n, i) => n + Math.max(0, i.onHand - i.reserved), 0),
      lowStockThreshold: preOrder ? 0 : v.inventoryItems.reduce((n, i) => Math.max(n, i.lowStockThreshold), 0),
      stockAt: [...(preOrder ? [] : v.inventoryItems)]
        .filter((i) => i.onHand - i.reserved > 0)
        .sort((a, b) => a.outlet.sortOrder - b.outlet.sortOrder)
        .map((i) => i.outlet.shortName),
    })),
    description: descriptionText(row.descriptionJson),
    highlights: row.highlights,
    careFacts: careFacts(row.careProfile),
    ...(typeof asObject(row.careProfile)?.reefSafe === "boolean" ? { reefSafe: asObject(row.careProfile)!.reefSafe as boolean } : {}),
    specs: specRows(row.specs),
    ...(photos[0] ? { photo: photos[0] } : {}),
    photos,
    representativePhoto: row.images[0]?.isRepresentative ?? false,
    stockAt: preOrder ? [] : stockAt(row),
    ...(preOrder ? { preOrderWait: row.preOrderWait! } : {}),
  };
}

/** The open outlets (the rows are read at open outlets only) where any of the product's sizes can be bought now. */
function stockAt(row: ProductRow): OutletRef[] {
  const found = new Map<string, { ref: OutletRef; order: number }>();
  for (const v of row.variants)
    for (const i of v.inventoryItems ?? [])
      if (i.onHand - i.reserved > 0) found.set(i.outlet.slug, { ref: { slug: i.outlet.slug, name: i.outlet.shortName }, order: i.outlet.sortOrder });
  return [...found.values()].sort((a, b) => a.order - b.order || a.ref.name.localeCompare(b.ref.name)).map((x) => x.ref);
}

/** "In stock at Changi Road, Yishun", or null when no outlet has any. Plain words, no badge (design rules). */
export const stockAtText = (at: OutletRef[]): string | null => (at.length ? `In stock at ${at.map((o) => o.name).join(", ")}` : null);

// ── Links and sums (safe in client components) ──

export const sectionHref: Record<Section, string> = {
  fish: "/marine-life/fish",
  invertebrates: "/marine-life/invertebrates",
  equipment: "/equipment",
  additives: "/additives",
};

/** The one address of a coral's page. */
export const specimenHref = (s: Pick<SpecimenView, "type" | "speciesSlug" | "code">) => `/corals/${s.type}/${s.speciesSlug}/${s.code.toLowerCase()}`;
/** A coral page's name in menus and breadcrumbs: "SPS Corals", "LPS Corals", "Soft corals". */
export const coralNavLabel = (label: string) => (/corals$/i.test(label) ? label : `${label} Corals`);
export const productHref = (p: Pick<ProductView, "section" | "slug">) => `${sectionHref[p.section]}/${p.slug}`;
export const fromPrice = (p: { variants: { priceCents: number }[] }) => (p.variants.length ? Math.min(...p.variants.map((v) => v.priceCents)) : 0);
export const totalStock = (p: { variants: { stock: number }[] }) => p.variants.reduce((n, v) => n + v.stock, 0);
