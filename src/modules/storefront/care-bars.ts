/**
 * The coral page's care bars and size bar (livelier look, part F). Pure helpers: they turn the words the shop entered
 * into how full a decorative bar is. The words stay on the page as the real information; a value these helpers don't
 * know gives no bar (words only), never a guess.
 */

/** The care facts that read as a level. Placement (lower, middle, upper) is a place, not a level: it gets no bar. */
export type CareBarFact = "lighting" | "flow" | "care" | "growth";

/** The choices the admin offers for each fact (catalog/species.ts CARE_OPTIONS), lowest first. */
const LEVEL = ["Low", "Low–Medium", "Medium", "Medium–High", "High"] as const;
export const CARE_BAR_SCALES: Record<CareBarFact, readonly string[]> = {
  lighting: LEVEL,
  flow: LEVEL,
  care: ["Beginner", "Intermediate", "Expert"],
  growth: ["Slow", "Moderate", "Fast"],
};

/** Lower case, with any dash (or "to") between two words read as one en dash: "Medium-High" is "Medium–High". */
const norm = (v: string) =>
  v
    .trim()
    .toLowerCase()
    .replace(/\s*(?:[-‐‑–—]|\bto\b)\s*/g, "–")
    .replace(/\s+/g, " ");

/** How full a fact's bar is: `filled` of `of` segments. Null for a missing or unknown value (no bar, words only). */
export function careLevel(fact: CareBarFact, value: string | null | undefined): { filled: number; of: number } | null {
  if (!value) return null;
  const scale = CARE_BAR_SCALES[fact];
  const at = scale.findIndex((s) => norm(s) === norm(value));
  return at < 0 ? null : { filled: at + 1, of: scale.length };
}

/**
 * The size bar for the size the owner typed ("6 cm", "about 4cm", "3–5 cm", "40 mm", "2 inch"): the size in
 * centimetres (the larger end of a range) and the end of a plain scale that holds it. Null when there is no size or
 * no unit to read it by: a bare number could be anything, so it gets no bar.
 */
export function sizeScale(note: string | null | undefined): { cm: number; max: number } | null {
  if (!note) return null;
  const m = /(\d+(?:\.\d+)?)(?:\s*(?:[-‐‑–—]|to)\s*(\d+(?:\.\d+)?))?\s*(cm|mm|inches|inch|in\b|")/i.exec(note);
  if (!m) return null;
  const n = Math.max(Number(m[1]), Number(m[2] ?? 0));
  const unit = m[3]!.toLowerCase();
  const cm = unit === "mm" ? n / 10 : unit === "cm" ? n : n * 2.54;
  if (!(cm > 0)) return null;
  // Leave a little room past the piece, so even the largest size on a scale doesn't fill the whole bar.
  const max = [5, 10, 15, 20, 30, 40, 50].find((s) => s >= cm * 1.1) ?? Math.ceil((cm * 1.1) / 10) * 10;
  return { cm: Math.round(cm * 10) / 10, max };
}
