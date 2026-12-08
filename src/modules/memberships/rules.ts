/**
 * Membership rules with no database (memberships design): the code's format, the dates, the states and the words the
 * checkout shows. Pure, so the admin, the checkout and the tests share one set of rules. Days are `YYYY-MM-DD`
 * strings: the Singapore day (`sgDay` in src/modules/shared/table-query.ts) for "today", and the `@db.Date` columns
 * read as `toISOString().slice(0, 10)`.
 */

/** 4 to 20 capital letters and numbers, no spaces. The database checks the same pattern. */
export const CODE_PATTERN = /^[A-Z0-9]{4,20}$/;

/** What a typed code becomes before it is checked or stored: trimmed and in capitals, so `tan88` works. */
export const normaliseCode = (raw: string): string => raw.trim().toUpperCase();

export const isCode = (s: string): boolean => CODE_PATTERN.test(s);

/** Letters kept from the name's first word in a suggested code. */
const SUGGEST_LETTERS = 8;

/**
 * The code the Add member form suggests: the first word of the name, letters only (accents dropped), up to 8, then
 * the digits given (`Tan Wei Ming` → `TAN88`). A name with fewer than two such letters gets `CF` instead.
 */
export function suggestCode(name: string, digits: () => string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  const letters = first
    .normalize("NFD")
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, SUGGEST_LETTERS);
  const d = digits().replace(/[^0-9]/g, "");
  const code = `${letters.length >= 2 ? letters : "CF"}${d}`;
  return isCode(code) ? code : `CF${d.padStart(2, "0")}`.slice(0, 20);
}

/** A membership's rate is a whole percentage in this range. */
export const MIN_RATE = 1;
export const MAX_RATE = 50;

/** A membership with fewer days left than this is "Ending soon" (and counted on the Overview). */
export const ENDING_SOON_DAYS = 14;

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dayString = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => dayString(dayNumber(day) + n);

/** The last day of a year that starts on `start`: `2026-12-08` → `2027-12-07`; `2028-02-29` → `2029-02-28`. */
export function yearLessADay(start: string): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  // Date.UTC rolls 29 February into 1 March in a year without it, so the day before is 28 February.
  return dayString(Date.UTC(y + 1, m - 1, d) / DAY_MS - 1);
}

/**
 * The new end day after Renew: a year on from the current end, or a year from today once the membership has ended
 * (ended early, or its end day has passed).
 */
export function renewedEnd(m: { endsOn: string; ended: boolean }, today: string): string {
  if (m.ended || m.endsOn < today) return yearLessADay(today);
  return yearLessADay(addDays(m.endsOn, 1));
}

/**
 * What Renew sets a membership's end to, on a Singapore day: `renewedEnd`, counted from its start day when it hasn't
 * started yet (so the end can't fall before the start). The service and the Renew confirm share it.
 */
export function renewalEnd(m: { startsOn: string; endsOn: string; ended: boolean }, today: string): string {
  const from = today < m.startsOn ? m.startsOn : today;
  return renewedEnd({ endsOn: m.endsOn, ended: m.ended || m.endsOn < today }, from);
}

export type MemberState = "NOT_STARTED" | "ACTIVE" | "ENDING_SOON" | "ENDED";

/** The state on a Singapore day. Start and end days are inclusive; End now (`endedAt`) ends it whatever the dates. */
export function membershipState(m: { startsOn: string; endsOn: string; endedAt: Date | null }, today: string): MemberState {
  if (m.endedAt !== null || today > m.endsOn) return "ENDED";
  if (today < m.startsOn) return "NOT_STARTED";
  return dayNumber(m.endsOn) - dayNumber(today) < ENDING_SOON_DAYS ? "ENDING_SOON" : "ACTIVE";
}

/** Whether the code gives the discount in this state. */
export const isUsable = (state: MemberState): boolean => state === "ACTIVE" || state === "ENDING_SOON";

/** What a member's name reads once the Owner has removed their details (the admin and the export). */
export const DETAILS_REMOVED = "Details removed";

export const STATE_LABEL: Record<MemberState, string> = {
  NOT_STARTED: "Starts later",
  ACTIVE: "Active",
  ENDING_SOON: "Ending soon",
  ENDED: "Ended",
};

/** What a membership covers: everything, or a set of top-level categories by id. */
export type Coverage = { all: true } | { all: false; sectionIds: string[] };

const listWords = (words: string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** `10% off items`, or `10% off equipment and additives` from the sections' names. */
export function coversText(ratePercent: number, sectionNames: string[] | "all"): string {
  if (sectionNames === "all" || sectionNames.length === 0) return `${ratePercent}% off items`;
  return `${ratePercent}% off ${listWords(sectionNames.map((n) => n.toLowerCase()))}`;
}

// ── The checkout's words (spec, "At checkout") ──

export const UNKNOWN_CODE = "We don't recognise this code. Check it, or ask us in the shop.";
export const ENDED_CODE = "This membership has ended. Ask us in the shop to renew it.";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** `This membership starts on 1 January 2027.` */
export function startsOnMessage(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return `This membership starts on ${d} ${MONTHS[m - 1]} ${y}.`;
}

export const appliedText = (covers: string): string => `Member code applied: ${covers}`;

/** The items a membership's coverage leaves out, by their labels (coral code, or the size). */
export const uncoveredText = (labels: string[]): string => `The member discount doesn't cover: ${labels.join(", ")}.`;

/**
 * What the checkout does with the answer to re-checking an applied code for a changed bag: apply the new amounts, or
 * remove the code only when the server refused the code itself (unknown, ended, not started). Too many checks, or a
 * lost answer, say nothing about the code, so it stays applied (Pay checks it again on the server).
 */
export const recheckAnswer = (r: { ok: boolean; code?: string } | null): "apply" | "keep" | "remove" =>
  !r ? "keep" : r.ok ? "apply" : r.code === "TOO_MANY" ? "keep" : "remove";

/** Said under an applied code that couldn't be checked again for the changed bag (too many checks just now). */
export const RECHECK_LATER = "We couldn't check your member code again just now. The discount is worked out again when you pay.";

/** A valid code that takes nothing off this bag (its coverage leaves every item out). */
export const COVERS_NOTHING = "This membership doesn't cover the items in your bag.";

/** The line under an applied code: nothing covered, the items left out, or nothing to say. */
export const coverageNote = (discountCents: number, uncovered: string[]): string | null =>
  discountCents === 0 ? COVERS_NOTHING : uncovered.length ? uncoveredText(uncovered) : null;
