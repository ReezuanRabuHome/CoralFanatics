import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { GET } from "@/app/api/health/route";
import { createPrisma } from "@/lib/db";
import { type HealthDeps, healthResponse } from "@/modules/system/health";
import { recordHeartbeat } from "@/modules/worker/heartbeat";
import { db, resetData } from "./helpers";

/**
 * GET /api/health (Phase 7 prep, Review Focus 5): public, for the uptime monitor and Docker's HEALTHCHECK.
 * 200 {"db":"ok","outbox":<pending emails>,"worker":"ok"|"late"|"unknown"} when the database answers, 503 {"db":"down"} with no details when it doesn't.
 */
beforeEach(() => resetData());

// Nothing listens on port 1: the connection is refused at once. No password, so nothing here looks like a secret.
const unreachable = createPrisma("postgresql://health@127.0.0.1:1/down");
afterAll(async () => {
  await unreachable.$disconnect().catch(() => {});
  await db.$disconnect();
});

const req = (ip = "203.0.113.50") => new Request("http://localhost/api/health", { headers: { "x-forwarded-for": ip } });
const mail = (status: "PENDING" | "SENT" | "FAILED") =>
  db.emailOutbox.create({ data: { to: "x@example.com", template: "order-new-owner", payload: {}, status } });

describe("/api/health", () => {
  test("answers 200 with the database ok and the number of emails waiting, never cached", async () => {
    await Promise.all([mail("PENDING"), mail("PENDING"), mail("SENT"), mail("FAILED")]);
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe('{"db":"ok","outbox":2,"worker":"unknown"}');
  });

  test("an empty outbox reads 0", async () => {
    const res = await GET(req());
    expect(await res.json()).toEqual({ db: "ok", outbox: 0, worker: "unknown" });
  });

  test('"worker" follows the heartbeat: ok within 5 minutes, late after, and the status stays 200 either way', async () => {
    const beat = (minutes: number) => recordHeartbeat({ at: new Date(Date.now() - minutes * 60_000), ok: true, released: 0, sent: 0, failedSteps: [] }, db);
    await beat(1);
    let res = await GET(req("203.0.113.70"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ db: "ok", outbox: 0, worker: "ok" });
    await beat(30);
    res = await GET(req("203.0.113.70"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ db: "ok", outbox: 0, worker: "late" });
  });

  test("a heartbeat that can't be read in time is unknown, not a failed check", async () => {
    const never = new Promise<never>(() => {});
    const slowSetting = { $queryRaw: db.$queryRaw.bind(db), emailOutbox: db.emailOutbox, setting: { findUnique: () => never } } as unknown as HealthDeps["db"];
    const res = await healthResponse(req("203.0.113.71"), { db: slowSetting, timeoutMs: 300 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ db: "ok", outbox: 0, worker: "unknown" });
  });

  test("answers 503 {db: down} with no stack, error message, address or version when the database can't be reached", async () => {
    const res = await healthResponse(req(), { db: unreachable });
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).toBe('{"db":"down"}');
    for (const leak of ["127.0.0.1", "ECONNREFUSED", "postgres", "health@", "Error", "at ", "prisma", "version"]) expect(text).not.toContain(leak);
  });

  test("a database that never answers is down after the timeout, not a hung request", async () => {
    const never = new Promise<never>(() => {});
    const hanging = { $queryRaw: () => never, emailOutbox: { count: () => never } } as unknown as HealthDeps["db"];
    const t0 = Date.now();
    const res = await healthResponse(req(), { db: hanging, timeoutMs: 200 });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"db":"down"}');
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  test("when the rate limiter itself can't reach the database, the answer is the same 503", async () => {
    const res = await healthResponse(req(), { limit: () => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:5432")) });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"db":"down"}');
  });

  test("60 requests a minute per visitor, then 429 with no body", async () => {
    for (let i = 0; i < 60; i++) expect((await GET(req("203.0.113.60"))).status, `request ${i + 1}`).toBe(200);
    const limited = await GET(req("203.0.113.60"));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    expect(await limited.text()).toBe("");
    // Another visitor is not affected.
    expect((await GET(req("203.0.113.61"))).status).toBe(200);
  });
});
