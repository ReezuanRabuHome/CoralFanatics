/**
 * The bag's lines and how they are read. Types and a parser only (no database), so the bag in the browser
 * and the server route share them. A line holds nothing but what is being bought: the code of a unique
 * coral, or the id of a size and how many. Titles, prices and photos always come from the server.
 */
import type { PhotoRef } from "./types";

export type BagLine = { kind: "specimen"; code: string } | { kind: "variant"; variantId: string; qty: number };

/** A bag line as the server found it, ready for the drawer. */
export type ResolvedLine = {
  /** `s:<coral code>` or `v:<size id>`: one per thing in the bag. */
  key: string;
  kind: BagLine["kind"];
  title: string;
  subtitle: string;
  href: string;
  unitCents: number;
  qty: number;
  /** Most that can be bought now: 1 for a unique coral, what is in stock for a size. */
  maxQty: number;
  isLivestock: boolean;
  photoLabel: string;
  photo?: PhotoRef;
  /** A pre-order: ordered in for the customer, with this wait ("usually 2–3 weeks"). The whole order waits for it. */
  preOrderWait?: string;
};

export type BagResolution = { lines: ResolvedLine[]; removed: number; capped: number };

export const MAX_BAG_LINES = 50;
export const MAX_LINE_QTY = 99;

const CODE = /^[A-Z0-9-]{1,40}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const lineKey = (l: BagLine): string => (l.kind === "specimen" ? `s:${l.code}` : `v:${l.variantId}`);

/** The lines of anything read from storage or a request: malformed ones are dropped, at most 50 are kept. */
export function parseBagLines(raw: unknown): BagLine[] {
  if (!Array.isArray(raw)) return [];
  const out: BagLine[] = [];
  for (const item of raw) {
    if (out.length >= MAX_BAG_LINES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    if (o.kind === "specimen" && typeof o.code === "string") {
      const code = o.code.trim().toUpperCase();
      if (CODE.test(code)) out.push({ kind: "specimen", code });
    } else if (o.kind === "variant" && typeof o.variantId === "string" && ID.test(o.variantId)) {
      const qty = o.qty;
      // A whole number from 1 up; more than 99 is held at 99 (a line is never lost for being large).
      if (typeof qty === "number" && Number.isInteger(qty) && qty >= 1) out.push({ kind: "variant", variantId: o.variantId, qty: Math.min(qty, MAX_LINE_QTY) });
    }
  }
  return out;
}
