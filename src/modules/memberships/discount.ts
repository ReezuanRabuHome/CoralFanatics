/**
 * The member discount (memberships design): the rate × the covered item lines' total, rounded half up to the cent, as
 * one amount for the order. Never on delivery. Pure, so the checkout preview and Pay work it out the same way.
 */
import type { Coverage } from "./rules";

/** An order line as the discount sees it: its label for "doesn't cover", its total and its top-level section. */
export type DiscountLine = { label: string; lineCents: number; sectionId: string | null };

export function memberDiscount(
  lines: DiscountLine[],
  ratePercent: number,
  coverage: Coverage,
): { discountCents: number; coveredCents: number; uncovered: string[] } {
  const covers = (l: DiscountLine) => coverage.all || (l.sectionId !== null && coverage.sectionIds.includes(l.sectionId));
  let coveredCents = 0;
  const uncovered: string[] = [];
  for (const l of lines) {
    if (covers(l)) coveredCents += l.lineCents;
    else uncovered.push(l.label);
  }
  return { discountCents: Math.floor((coveredCents * ratePercent + 50) / 100), coveredCents, uncovered };
}
