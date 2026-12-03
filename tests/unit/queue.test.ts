import { describe, expect, test } from "vitest";
import { limitConcurrency, QueueFullError } from "@/lib/queue";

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

describe("limitConcurrency with maxWaiting", () => {
  test("refuses a task at once when the line is full, runs it again once there is room", async () => {
    const run = limitConcurrency(1, { maxWaiting: 2 });
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const ran: number[] = [];
    const task = (i: number) => run(async () => (await gate, ran.push(i), i));
    const first = [task(0), task(1), task(2)]; // one running, two waiting
    expect(run.full()).toBe(true);
    await expect(task(3)).rejects.toBeInstanceOf(QueueFullError);
    open();
    expect(await Promise.all(first)).toEqual([0, 1, 2]);
    expect(ran).toEqual([0, 1, 2]); // the refused task never ran
    expect(run.full()).toBe(false);
    expect(await task(4)).toBe(4);
  });
});
