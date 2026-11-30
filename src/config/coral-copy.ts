/**
 * The approved words for the coral pages (rev 4), keyed by the coral category's ID code. The SPS and
 * LPS copy is the approved Phase 1 text. The Soft corals copy is adapted from the approved Mushrooms
 * text, because the owner moved Mushrooms under Soft corals on 30 Nov (listed for review in
 * docs/design-issues-for-review.md). A coral category added later in the admin has no entry here: it
 * shows its own name, and its description as the blurb.
 */
export type CoralCopy = { label: string; title: string; eyebrow: string; blurb: string };

export const coralCopy: Readonly<Record<string, CoralCopy>> = {
  SPS: {
    label: "SPS",
    title: "SPS corals",
    eyebrow: "Small-polyp stony",
    blurb: "Small-polyp stony corals, including Acropora and Montipora. Every piece is sold individually.",
  },
  LPS: {
    label: "LPS",
    title: "LPS corals",
    eyebrow: "Large-polyp stony",
    blurb: "Large-polyp stony corals, including hammers, torches, chalices and acans.",
  },
  SFT: {
    label: "Soft corals",
    title: "Soft corals",
    eyebrow: "Soft corals and corallimorphs",
    blurb: "Soft corals and mushrooms, including Ricordea, Rhodactis and Discosoma, sold piece by piece.",
  },
};

/** The words for a coral category: the approved copy for its code, else its name and description. */
export function coralCopyFor(category: { specimenCode: string | null; name: string; description: string | null }): CoralCopy {
  const code = category.specimenCode;
  const approved = code && Object.hasOwn(coralCopy, code) ? coralCopy[code] : undefined;
  return approved ?? { label: category.name, title: category.name, eyebrow: "", blurb: category.description?.trim() ?? "" };
}
