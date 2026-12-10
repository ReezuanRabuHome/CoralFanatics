import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { MAX_BAG_LINES } from "@/modules/storefront/bag-lines";
import { memberForCheckout } from "@/modules/memberships/checkout";
import { appliedText, coversText, UNKNOWN_CODE } from "@/modules/memberships/rules";
import { parse, Refusal } from "@/modules/shared/service";
import { readStoreDetails } from "@/modules/store-details/read";
import { lineSchema, priceOrder } from "./service";

/**
 * The checkout's Apply (memberships design, "At checkout"): what a member code would take off this bag. A preview
 * only: it holds nothing and writes nothing, and Pay checks the code and prices the order again inside the order's
 * transaction. The answer carries the words, the rate and the amounts, never the member's name, email or phone.
 */

export type MemberCodePreview =
  | { ok: true; text: string; ratePercent: number; discountCents: number; subtotalCents: number; uncovered: string[] }
  | { ok: false; error: string; code: "MEMBER_CODE" };

const ITEM = "Something in your bag isn't valid. Please refresh the page.";
const previewSchema = z.object({
  code: z.string({ error: UNKNOWN_CODE }).max(40, UNKNOWN_CODE),
  lines: z.array(lineSchema, { error: ITEM }).min(1, "Your bag is empty.").max(MAX_BAG_LINES, "Your bag has too many lines."),
});

export async function previewMemberCode(input: unknown): Promise<MemberCodePreview> {
  try {
    const { code, lines } = parse(previewSchema, input);
    const now = new Date();
    return await prisma.$transaction(async (tx) => {
      // Read only, and no row locks: the preview never waits for, or blocks, a checkout or a staff change.
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const member = await memberForCheckout(tx, code, now, { lock: false });
      // The method doesn't change the items or the discount (delivery is never discounted).
      const priced = await priceOrder(tx, lines, "COLLECTION", member, (await readStoreDetails(tx)).deliveryFee);
      const covers = priced.memberCovers;
      return {
        ok: true as const,
        text: appliedText(coversText(member.ratePercent, !covers || covers.all ? "all" : covers.sections.map((s) => s.name))),
        ratePercent: member.ratePercent,
        discountCents: priced.discountCents,
        subtotalCents: priced.subtotalCents,
        uncovered: priced.uncovered,
      };
    });
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, error: e.message, code: "MEMBER_CODE" };
    throw e;
  }
}
