/**
 * The homepage "Depth dive" (motion 2) as a function of scroll progress p (0 → 1):
 * depth in metres for the gauge, opacities for the mid-water and deep layers, and
 * how visible the marine snow is. Pure, so it can be unit-tested.
 */
export const MAX_DEPTH_M = 30;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function depthAt(progress: number): { metres: number; mid: number; deep: number; snow: number } {
  const p = Math.min(1, Math.max(0, progress));
  return {
    metres: Math.round(p * MAX_DEPTH_M),
    mid: smoothstep(0.15, 0.5, p),
    deep: smoothstep(0.5, 0.85, p),
    snow: 0.2 + 0.8 * smoothstep(0.2, 0.9, p),
  };
}
