/**
 * What the shop's pages are given: database rows mapped to plain objects (src/modules/storefront/map.ts).
 * The field names are the ones the shop components used with the Phase 1 sample data, so the
 * components keep their markup. Types only: safe to import from client components.
 */
import type { DescNode } from "@/modules/catalog/description";

export type DescriptionBlock = DescNode;

export type SpecimenStatus = "AVAILABLE" | "RESERVED" | "SOLD" | "UNAVAILABLE" | "DRAFT";

/** The four shop sections that hold counted products. */
export type Section = "fish" | "invertebrates" | "equipment" | "additives";

/** One processed photo: the sizes live under `keyBase` (see src/modules/media/widths.ts). */
export type PhotoRef = {
  keyBase: string;
  width: number;
  height: number;
  alt: string;
  dominantColour?: string;
  blurDataUrl?: string;
};

/** Care facts from the species' care profile, in the words the admin offers. Missing ones are left out. */
export type CareFacts = {
  lighting?: string;
  flow?: string;
  placement?: string;
  care?: string;
  growth?: string;
  /** Peaceful, Semi-aggressive, Aggressive: set for fish and invertebrates; the coral page doesn't show it. */
  temperament?: string;
};

/** A unique coral as the shop shows it. */
export type SpecimenView = CareFacts & {
  code: string;
  speciesSlug: string;
  species: string;
  scientificName: string;
  /** The coral page it belongs to: the slug of its category under Corals (sps, lps, soft-corals). */
  type: string;
  /** That category's short name (SPS, LPS, Soft corals). */
  typeLabel: string;
  /** The species' own category below the type (Acropora, Mushrooms…), used by the Type filter. */
  subType: string;
  priceCents: number;
  status: SpecimenStatus;
  /** The size exactly as staff typed it ("6 cm", "3–4 cm"), or null when none was given. */
  sizeNote: string | null;
  notes: string;
  colours: string[];
  /** Singapore calendar days since it was listed: 0 today, 1 yesterday. */
  listedDaysAgo: number;
  /** The main photo. */
  photo?: PhotoRef;
  /** The photos loaded, main one first: every photo on the coral page, the first two in lists (cards crossfade to the second). */
  photos: PhotoRef[];
  /** The species description, when the shop has written one. */
  description?: DescriptionBlock[];
  /** The outlet the piece is at, by its short name ("Changi Road"), and its slug for the outlet filter. */
  outlet: string;
  outletSlug: string;
};

/** An outlet as shoppers see it: its short name and its slug (the `?outlet=` filter). */
export type OutletRef = { slug: string; name: string };

export type VariantView = {
  id: string;
  name: string;
  priceCents: number;
  /** What can still be bought: on hand less what checkouts hold. */
  stock: number;
  /** This size's own low-stock number ("Only N left" when stock is at or below it). */
  lowStockThreshold: number;
  /** The open outlets with this size in stock, by short name, in the shop's order. */
  stockAt: string[];
};

/** A counted product (fish, invertebrates, equipment, additives) as the shop shows it. */
export type ProductView = {
  id: string;
  slug: string;
  name: string;
  brand?: string;
  scientificName?: string;
  section: Section;
  /** Its category's name (Tangs, Filtration…). */
  subCategory: string;
  isLivestock: boolean;
  /** Active sizes only, in the admin's order. */
  variants: VariantView[];
  /** As written in the admin (the safe description format, see src/modules/catalog/description.ts). */
  description: string;
  highlights: string[];
  /** Care facts from the product's care profile (fish and invertebrates), in the admin's words; missing ones are left out. */
  careFacts: CareFacts;
  /** Reef safe, when the shop said yes or no. */
  reefSafe?: boolean;
  /** Specifications as [label, value] rows: "At a glance" for livestock, "Tech specs" for dry goods. */
  specs: [string, string][];
  photo?: PhotoRef;
  /** The photos loaded, main one first: every photo on the product page, the first two in lists (cards crossfade to the second). */
  photos: PhotoRef[];
  /** The main photo shows the kind of animal, not the exact one. */
  representativePhoto: boolean;
  /** The open outlets where any size can be bought now, in the shop's order (empty when sold out). */
  stockAt: OutletRef[];
  /** A pre-order, ordered in for each customer: what shoppers read about the wait. Its sizes never sell out. */
  preOrderWait?: string;
};

/** A coral page (a category directly under Corals) with its approved words. */
export type CoralTypeView = {
  slug: string;
  code: string | null;
  name: string;
  label: string;
  title: string;
  eyebrow: string;
  blurb: string;
  /** Corals on sale now (AVAILABLE) in this type, not counting hidden sub-categories. */
  available: number;
};
