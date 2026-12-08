/**
 * Which drawn icon an equipment tile shows (livelier look, part G). The names come from the shop's own category tree,
 * so they are matched by keyword, not listed: a pump turns, a light shines, bubbles rise in a filter, a drop falls into
 * a test tube, and anything else gets a plain box that lifts its lid. Pure, so it is unit tested.
 */
export type EquipmentIconKind = "pump" | "light" | "bubbles" | "drop" | "generic";

// Checked in this order; each pattern matches at the start of a word ("Return pumps", "LED lighting", "Salt & Testing").
const RULES: [EquipmentIconKind, RegExp][] = [
  ["pump", /\b(pumps?|wave ?makers?|powerheads?|return|flow)\b/],
  ["light", /\b(light(s|ing)?|leds?|lamps?)\b/],
  ["bubbles", /\b(skimmers?|filt(er|ers|ration)|reactors?|media|sumps?)\b/],
  ["drop", /\b(additives?|supplements?|dos(ing|ers?)|salts?|test(s|ing)?|balling|trace|elements?)\b/],
];

export function equipmentIconFor(name: string): EquipmentIconKind {
  const n = name.toLowerCase();
  for (const [kind, re] of RULES) if (re.test(n)) return kind;
  return "generic";
}
