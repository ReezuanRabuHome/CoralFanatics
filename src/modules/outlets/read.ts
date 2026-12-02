import "server-only";
import { prisma } from "@/lib/db";
import { readHours, type OutletFacts } from "@/lib/stores";

/**
 * The shop's outlets, read once and shared (outlets design, 2 Dec 2026). Every reader that prints an outlet (the
 * footer, the homepage Visit block, the JSON-LD, the emails, the packing slip, Settings, the checkout) goes through
 * here, so they can't disagree.
 *
 * Outlets change rarely and only from Settings → Outlets, so the list is kept in this process for a short while
 * (OUTLET_CACHE_MS, 5 seconds: one read per burst of page views) and dropped at once when an outlet is saved here (forgetOutlets). Another process (the worker)
 * sees a change within that time at most. The cache is off under tests, which change outlets directly.
 */

export type Outlet = OutletFacts & {
  id: string;
  shortName: string;
  slug: string;
  sortOrder: number;
  active: boolean;
};

const OUTLET_CACHE_MS = process.env.NODE_ENV === "test" ? 0 : 5_000;
let cached: { at: number; list: Promise<Outlet[]> } | null = null;

const select = { id: true, name: true, shortName: true, slug: true, addressLines: true, postalCode: true, hours: true, sortOrder: true, active: true };

/** One row as the readers use it: hours checked and typed (readHours). */
export const toOutlet = (o: {
  id: string;
  name: string;
  shortName: string;
  slug: string;
  addressLines: string[];
  postalCode: string;
  hours: unknown;
  sortOrder: number;
  active: boolean;
}): Outlet => ({ ...o, hours: readHours(o.hours) });

/** Every outlet, open or closed, in the shop's order (sort order, then name). */
export function allOutlets(): Promise<Outlet[]> {
  const now = Date.now();
  if (cached && now - cached.at < OUTLET_CACHE_MS) return cached.list;
  const list = prisma.outlet
    .findMany({ select, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] })
    .then((rows) => rows.map(toOutlet))
    .catch((e) => {
      cached = null; // never keep a failure
      throw e;
    });
  cached = { at: now, list };
  return list;
}

/** The open outlets, in the shop's order: what shoppers see and can collect from. */
export async function activeOutlets(): Promise<Outlet[]> {
  return (await allOutlets()).filter((o) => o.active);
}

/** Drops the kept list, so the next read sees a change just saved. */
export function forgetOutlets(): void {
  cached = null;
}
