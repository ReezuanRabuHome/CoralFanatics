const MAX = 40;
const letters = (word: string) =>
  word
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 3)
    .toUpperCase();
const words = (s: string) => s.split(/\s+/).map(letters).filter(Boolean);

/**
 * A suggested SKU: three letters of up to three words of the product name, then three letters of the
 * size's first word, e.g. "Ocellaris Clownfish" + "Small" gives OCE-CLO-SMA. A clash gets -2, -3…
 * Never longer than 40 characters.
 */
export function suggestSku(productName: string, variantName: string, taken: Set<string>): string {
  const parts = [...words(productName).slice(0, 3), ...words(variantName).slice(0, 1)];
  const base = parts.join("-").slice(0, MAX) || "SKU";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = base.slice(0, MAX - suffix.length).replace(/-$/, "") + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}
