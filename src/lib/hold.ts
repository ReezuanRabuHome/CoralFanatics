/**
 * The "Held for you" countdown (motion 4): what the hold looks like after
 * elapsedMs of a hold lasting totalSeconds (the server's HOLD_MINUTES; 15 by
 * default, matching the reservation timeout in Deliverable 8). speed > 1
 * compresses time (unit tests only; the shop always counts in real time).
 * Under reduced motion the bar steps down once a minute instead of draining.
 * Pure, so it can be unit-tested.
 */
export const HOLD_SECONDS = 900;
export const WARNING_SECONDS = 120;

export function holdView(
  elapsedMs: number,
  opts: { totalSeconds?: number; speed?: number; reduced?: boolean } = {},
): { remainingSeconds: number; fraction: number; label: string; warning: boolean; expired: boolean } {
  const total = opts.totalSeconds ?? HOLD_SECONDS;
  const remaining = total - (elapsedMs / 1000) * (opts.speed ?? 1);
  const left = Math.max(0, remaining);
  const whole = Math.ceil(left);
  const label = `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
  const fraction = opts.reduced ? (Math.ceil(left / 60) * 60) / total : left / total;
  return {
    remainingSeconds: remaining,
    fraction: Math.min(1, fraction),
    label,
    warning: remaining > 0 && remaining <= WARNING_SECONDS,
    expired: remaining <= 0,
  };
}
