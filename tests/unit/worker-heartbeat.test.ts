import { describe, expect, test } from "vitest";
import { heartbeatFromValue, heartbeatValue, lastRunWords, WORKER_LATE_MINUTES, workerState, workerWarning } from "@/modules/worker/heartbeat";

/**
 * The worker's heartbeat (pre-launch polish, item 3): what each run writes, how it is read back, and when the System
 * page, the Overview and /api/health call the worker late. The database side is in tests/integration/worker.test.ts.
 */
const NOW = new Date("2026-12-03T04:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const beat = (minutes: number, over = {}) => ({ at: ago(minutes), ok: true, released: 0, sent: 0, failedSteps: [], ...over });

describe("the worker's heartbeat", () => {
  test("is stored as plain JSON and read back the same", () => {
    const b = beat(1, { ok: false, released: 2, sent: 3, failedSteps: ["emails"] });
    const value = heartbeatValue(b);
    expect(value).toEqual({ at: "2026-12-03T03:59:00.000Z", ok: false, released: 2, sent: 3, failedSteps: ["emails"] });
    expect(heartbeatFromValue(JSON.parse(JSON.stringify(value)))).toEqual(b);
  });

  test("a value that isn't a heartbeat reads as none", () => {
    for (const v of [null, undefined, "x", 3, [], {}, { at: "not a date" }, { at: 5 }]) expect(heartbeatFromValue(v), JSON.stringify(v)).toBeNull();
    // Missing counts are tolerated (read as 0), so an older heartbeat still shows its time.
    expect(heartbeatFromValue({ at: "2026-12-03T03:59:00.000Z" })).toEqual({ at: ago(1), ok: true, released: 0, sent: 0, failedSteps: [] });
  });

  test(`ok up to ${WORKER_LATE_MINUTES} minutes, late after, unknown with no heartbeat`, () => {
    expect(workerState(beat(0), NOW)).toBe("ok");
    expect(workerState(beat(WORKER_LATE_MINUTES), NOW)).toBe("ok");
    expect(workerState(beat(WORKER_LATE_MINUTES + 0.1), NOW)).toBe("late");
    expect(workerState(beat(90), NOW)).toBe("late");
    expect(workerState(null, NOW)).toBe("unknown");
    // A clock a little ahead of the database's isn't "late".
    expect(workerState(beat(-1), NOW)).toBe("ok");
  });

  test("the warning names how long, in plain words, and says what stops", () => {
    expect(workerWarning(beat(2), NOW)).toBeNull();
    expect(workerWarning(beat(7), NOW)).toBe("The worker hasn't run for 7 minutes: holds won't expire and emails won't send.");
    expect(workerWarning(beat(125), NOW)).toBe("The worker hasn't run for 2 hours: holds won't expire and emails won't send.");
    expect(workerWarning(beat(3 * 1440), NOW)).toBe("The worker hasn't run for 3 days: holds won't expire and emails won't send.");
    expect(workerWarning(null, NOW)).toBe("The worker hasn't recorded a run yet: holds won't expire and emails won't send.");
  });

  test("the last run reads in plain words", () => {
    expect(lastRunWords(ago(0.2), NOW)).toBe("Last run: less than a minute ago");
    expect(lastRunWords(ago(1), NOW)).toBe("Last run: 1 minute ago");
    expect(lastRunWords(ago(2.5), NOW)).toBe("Last run: 2 minutes ago");
    expect(lastRunWords(ago(180), NOW)).toBe("Last run: 3 hours ago");
  });
});
