/**
 * The homepage "Depth dive" (motion 2) as a function of scroll progress p (0 → 1):
 * opacities for the mid-water and deep layers, and how visible the marine snow is.
 * Pure, so it can be unit-tested.
 */

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function depthAt(progress: number): { mid: number; deep: number; snow: number } {
  const p = Math.min(1, Math.max(0, progress));
  return {
    mid: smoothstep(0.15, 0.5, p),
    deep: smoothstep(0.5, 0.85, p),
    snow: 0.2 + 0.8 * smoothstep(0.2, 0.9, p),
  };
}
