/**
 * One frame of the specimen-ID "decode" on product cards (motion 3).
 * The first three characters ("CF-") and every dash stay fixed; the rest are
 * revealed left to right as progress goes 0 → 1, with random characters standing
 * in for the unrevealed ones. Pure, so it can be unit-tested with a fixed rand.
 */
const CHARS = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const FIXED_PREFIX = 3;

export function scrambleFrame(code: string, progress: number, rand: () => number): string {
  if (progress >= 1) return code;
  const p = Math.max(0, progress);
  const revealed = FIXED_PREFIX + Math.floor(p * (code.length - FIXED_PREFIX));
  let out = "";
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    out += i < revealed || ch === "-" ? ch : CHARS[Math.floor(rand() * CHARS.length) % CHARS.length];
  }
  return out;
}
