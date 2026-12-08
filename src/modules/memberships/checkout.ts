import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { Refusal } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { ENDED_CODE, isCode, membershipState, normaliseCode, startsOnMessage, UNKNOWN_CODE, type Coverage } from "./rules";

/**
 * The membership lookup the checkout uses (memberships design, "At checkout"): a typed code to the terms that price an
 * order, and nothing else. It reads only the code, rate, coverage and dates: never the member's name, email, phone or
 * note, so they can't reach the checkout page.
 */

type Tx = Prisma.TransactionClient;

/** What a code gives at checkout: the membership, its code (in capitals), its rate and what it covers. */
export type MemberTerms = { membershipId: string; code: string; ratePercent: number; coverage: Coverage };

/** A code that gives no discount (unknown, ended or not started): the checkout shows its words under the field. */
export class MemberCodeRefusal extends Refusal {}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The terms for a typed code on the Singapore day of `now`, or a MemberCodeRefusal with the spec's words.
 *
 * With `lock` (placing an order, ADR 0006 step 0) the membership row is taken FOR SHARE first, so an End now, a
 * Change code or a change of rate or coverage (each takes the row FOR UPDATE, and nothing else) waits for this order,
 * or commits first and is seen here. The row is found by its current code: a code changed a moment ago no longer
 * matches once the change commits (PostgreSQL re-checks the WHERE after the wait), so an old code is refused.
 */
export async function memberForCheckout(tx: Tx, raw: string, now: Date, opts: { lock: boolean }): Promise<MemberTerms> {
  const code = normaliseCode(raw);
  if (!isCode(code)) throw new MemberCodeRefusal(UNKNOWN_CODE);
  let id: string | undefined;
  if (opts.lock) {
    const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Membership" WHERE code = ${code} FOR SHARE`;
    id = row?.id;
    if (!id) throw new MemberCodeRefusal(UNKNOWN_CODE);
  }
  const m = await tx.membership.findUnique({
    where: id ? { id } : { code },
    select: { id: true, code: true, ratePercent: true, coversAll: true, coverSectionIds: true, startsOn: true, endsOn: true, endedAt: true },
  });
  if (!m || m.code !== code) throw new MemberCodeRefusal(UNKNOWN_CODE);
  const startsOn = dayOf(m.startsOn);
  const state = membershipState({ startsOn, endsOn: dayOf(m.endsOn), endedAt: m.endedAt }, sgDay(now));
  if (state === "ENDED") throw new MemberCodeRefusal(ENDED_CODE);
  if (state === "NOT_STARTED") throw new MemberCodeRefusal(startsOnMessage(startsOn));
  return {
    membershipId: m.id,
    code: m.code,
    ratePercent: m.ratePercent,
    coverage: m.coversAll ? { all: true } : { all: false, sectionIds: m.coverSectionIds },
  };
}
