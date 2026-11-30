import { describe, expect, test } from "vitest";
import { limitConcurrency } from "@/lib/queue";

describe("limitConcurrency", () => {
  test("never runs more than the limit at once, and runs everything", async () => {
    const run = limitConcurrency(2);
    let active = 0;
    let peak = 0;
    const done: number[] = [];
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        run(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 10));
          active--;
          done.push(i);
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(done.sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test("a failing task doesn't block the queue", async () => {
    const run = limitConcurrency(1);
    await expect(run(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await run(async () => 42)).toBe(42);
  });
});
