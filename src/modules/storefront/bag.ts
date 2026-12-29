import "server-only";
import { prisma } from "@/lib/db";
import { productInclude, productHref, specimenHref, specimenInclude, toProductView, toSpecimenView } from "./map";
import { lineKey, MAX_LINE_QTY, type BagLine, type BagResolution, type ResolvedLine } from "./bag-lines";
import { loadCategoryTree, visibleProductWhere, visibleSpecimenWhere } from "./visibility";

export type { BagLine, BagResolution, ResolvedLine } from "./bag-lines";

/**
 * The bag, as the server sees it (Phase 4 spec, decision 12). Only the code of a coral and the id and
 * quantity of a size are taken from the request; titles, prices, stock and photos are read here.
 *
 * - A coral is bought only while it is AVAILABLE (reserved, sold, hidden and unknown ones are removed).
 * - A size is bought only while it is ACTIVE, its product is visible and some is left (not on hand less
 *   held). Its quantity is lowered to what is left.
 * - Lines for the same coral or size are merged. Order is kept.
 * - `heldOrderId`: the shopper's own order on hold (from their order cookie, never from the request body). Its
 *   corals still count as theirs and its held stock as left for them, so paying, cancelling or a hold running out
 *   never takes those lines out of their bag.
 */
export async function resolveBag(lines: BagLine[], opts: { heldOrderId?: string | null } = {}): Promise<BagResolution> {
  const codes = [...new Set(lines.flatMap((l) => (l.kind === "specimen" ? [l.code] : [])))];
  const wanted = new Map<string, number>();
  for (const l of lines) if (l.kind === "variant") wanted.set(l.variantId, (wanted.get(l.variantId) ?? 0) + l.qty);

  const tree = await loadCategoryTree();
  const [corals, products] = await Promise.all([
    codes.length
      ? prisma.specimen.findMany({
          where: {
            AND: [
              visibleSpecimenWhere,
              { code: { in: codes } },
              { OR: [{ status: "AVAILABLE" }, ...(opts.heldOrderId ? [{ status: "RESERVED" as const, reservedOrderId: opts.heldOrderId }] : [])] },
            ],
          },
          include: specimenInclude(1),
        })
      : [],
    wanted.size
      ? prisma.product.findMany({
          where: { AND: [visibleProductWhere, { variants: { some: { id: { in: [...wanted.keys()] }, status: "ACTIVE" } } }] },
          include: productInclude(1),
        })
      : [],
  ]);

  // What the shopper's own hold keeps back for them, per size.
  const heldForMe = new Map<string, number>();
  if (opts.heldOrderId && wanted.size)
    for (const r of await prisma.stockReservation.findMany({
      where: { orderId: opts.heldOrderId, status: "ACTIVE" },
      select: { quantity: true, inventoryItem: { select: { variantId: true } } },
    }))
      heldForMe.set(r.inventoryItem.variantId, (heldForMe.get(r.inventoryItem.variantId) ?? 0) + r.quantity);

  const found = new Map<string, ResolvedLine>();
  const now = new Date();
  for (const row of corals) {
    const s = toSpecimenView(row, tree, now);
    if (!s.type) continue; // a unique piece outside Corals has no shop page yet
    found.set(`s:${s.code}`, {
      key: `s:${s.code}`,
      kind: "specimen",
      title: s.species,
      subtitle: s.code,
      href: specimenHref(s),
      unitCents: s.priceCents,
      qty: 1,
      maxQty: 1,
      isLivestock: true,
      photoLabel: `${s.species} ${s.code}`,
      ...(s.photo ? { photo: s.photo } : {}),
    });
  }
  let capped = 0;
  for (const row of products) {
    const section = tree.section(row.categoryId);
    if (!section) continue;
    const p = toProductView(row, section, tree);
    for (const v of p.variants) {
      const qty = wanted.get(v.id);
      const left = v.stock + (heldForMe.get(v.id) ?? 0);
      if (qty === undefined || left <= 0) continue;
      const key = `v:${v.id}`;
      // One line holds at most 99, and never more than is left.
      const maxQty = Math.min(left, MAX_LINE_QTY);
      if (qty > maxQty) capped++;
      found.set(key, {
        key,
        kind: "variant",
        title: p.name,
        subtitle: p.variants.length > 1 ? v.name : (p.brand ?? v.name),
        href: productHref(p),
        unitCents: v.priceCents,
        qty: Math.min(qty, maxQty),
        maxQty,
        isLivestock: p.isLivestock,
        photoLabel: p.name,
        ...(p.photo ? { photo: p.photo } : {}),
        ...(p.preOrderWait ? { preOrderWait: p.preOrderWait } : {}),
      });
    }
  }

  const asked = [...new Set(lines.map(lineKey))];
  const resolved = asked.flatMap((k) => found.get(k) ?? []);
  return { lines: resolved, removed: asked.length - resolved.length, capped };
}
