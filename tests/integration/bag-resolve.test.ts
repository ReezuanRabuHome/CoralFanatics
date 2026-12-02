import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { seed } from "../../prisma/seed";
import { POST } from "@/app/api/bag/resolve/route";
import { limitRequest } from "@/modules/auth/rate-limit";
import { resolveBag } from "@/modules/storefront/bag";
import { parseBagLines } from "@/modules/storefront/bag-lines";
import { db, resetData } from "./helpers";

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

const variantOf = async (slug: string, orderBy: "asc" | "desc" = "asc") =>
  db.productVariant.findFirstOrThrow({ where: { product: { slug }, status: "ACTIVE" }, orderBy: { sortOrder: orderBy }, include: { inventoryItems: true } });

function post(body: unknown, ip = "203.0.113.7") {
  return POST(
    new Request("http://localhost/api/bag/resolve", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    }),
  );
}

describe("bag resolve", () => {
  test("resolve uses server prices and ignores anything else sent", async () => {
    const v = await variantOf("royal-gramma");
    const coral = await db.specimen.findUniqueOrThrow({ where: { code: "CF-SPS-0142" }, include: { product: true } });
    const res = await post({
      lines: [
        { kind: "specimen", code: "cf-sps-0142", priceCents: 1, unitCents: 1, title: "Free coral", photo: "/x.jpg" },
        { kind: "variant", variantId: v.id, qty: 2, priceCents: 1, title: "Free fish", href: "https://evil.example" },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body.removed).toBe(0);
    expect(body.capped).toBe(0);
    expect(body.lines).toHaveLength(2);
    const [c, f] = body.lines;
    expect(c).toMatchObject({
      key: "s:CF-SPS-0142",
      title: coral.product.name,
      subtitle: "CF-SPS-0142",
      unitCents: coral.priceCents,
      qty: 1,
      maxQty: 1,
      isLivestock: true,
    });
    expect(c.href).toBe("/corals/sps/fox-flame-acropora/cf-sps-0142");
    expect(f).toMatchObject({ key: `v:${v.id}`, title: "Royal Gramma", unitCents: v.priceCents, qty: 2, isLivestock: true });
    expect(f.href).toBe("/marine-life/fish/royal-gramma");
    expect(f.maxQty).toBe(v.inventoryItems[0]!.onHand - v.inventoryItems[0]!.reserved);
    expect(JSON.stringify(body)).not.toContain("Free");
    expect(JSON.stringify(body)).not.toContain("evil.example");
  });

  test("a sold coral is removed with a count", async () => {
    const lines = await resolveBag([
      { kind: "specimen", code: "CF-SPS-0142" },
      { kind: "specimen", code: "CF-SPS-0131" }, // sold
      { kind: "specimen", code: "CF-SPS-0139" }, // reserved
      { kind: "specimen", code: "CF-SPS-9999" }, // unknown
    ]);
    expect(lines.lines.map((l) => l.key)).toEqual(["s:CF-SPS-0142"]);
    expect(lines.removed).toBe(3);
    await db.specimen.update({ where: { code: "CF-SPS-0145" }, data: { status: "DRAFT" } });
    const hidden = await resolveBag([{ kind: "specimen", code: "CF-SPS-0145" }]);
    expect(hidden).toEqual({ lines: [], removed: 1, capped: 0 });
  });

  test("a quantity above stock is capped", async () => {
    const v = await variantOf("reef-salt-mix", "desc");
    const stock = v.inventoryItems[0]!.onHand - v.inventoryItems[0]!.reserved;
    expect(stock).toBeGreaterThan(0);
    expect(stock).toBeLessThan(90);
    const r = await resolveBag([{ kind: "variant", variantId: v.id, qty: stock + 5 }]);
    expect(r.capped).toBe(1);
    expect(r.removed).toBe(0);
    expect(r.lines[0]).toMatchObject({ qty: stock, maxQty: stock });
    // Duplicate lines for one size are merged before the cap.
    const merged = await resolveBag([
      { kind: "variant", variantId: v.id, qty: 1 },
      { kind: "variant", variantId: v.id, qty: 1 },
    ]);
    expect(merged.lines).toHaveLength(1);
    expect(merged.lines[0]!.qty).toBe(Math.min(2, stock));
    // What checkouts hold is not for sale.
    await db.inventoryItem.update({ where: { id: v.inventoryItems[0]!.id }, data: { reserved: v.inventoryItems[0]!.onHand } });
    expect(await resolveBag([{ kind: "variant", variantId: v.id, qty: 1 }])).toEqual({ lines: [], removed: 1, capped: 0 });
  });

  test("with 150 in stock a line holds at most 99 and survives", async () => {
    const v = await variantOf("reef-salt-mix", "desc");
    await db.inventoryItem.update({ where: { id: v.inventoryItems[0]!.id }, data: { onHand: 150, reserved: 0 } });
    const r = await resolveBag(parseBagLines([{ kind: "variant", variantId: v.id, qty: 150 }]));
    expect(r.removed).toBe(0);
    expect(r.lines[0]).toMatchObject({ qty: 99, maxQty: 99 });
    expect(r.capped).toBe(0); // the parser already held it at 99
    expect((await resolveBag([{ kind: "variant", variantId: v.id, qty: 150 }])).capped).toBe(1);
    // Duplicates merge to at most 99 too.
    const merged = await resolveBag([
      { kind: "variant", variantId: v.id, qty: 60 },
      { kind: "variant", variantId: v.id, qty: 60 },
    ]);
    expect(merged.lines[0]!.qty).toBe(99);
  });

  test("a draft product's variant is removed", async () => {
    const v = await variantOf("royal-gramma");
    const keep = await variantOf("yellow-watchman-goby");
    await db.product.update({ where: { slug: "royal-gramma" }, data: { status: "DRAFT" } });
    let r = await resolveBag([
      { kind: "variant", variantId: v.id, qty: 1 },
      { kind: "variant", variantId: keep.id, qty: 1 },
    ]);
    expect(r.lines.map((l) => l.key)).toEqual([`v:${keep.id}`]);
    expect(r.removed).toBe(1);
    await db.product.update({ where: { slug: "royal-gramma" }, data: { status: "PUBLISHED" } });
    await db.productVariant.update({ where: { id: v.id }, data: { status: "ARCHIVED" } });
    r = await resolveBag([{ kind: "variant", variantId: v.id, qty: 1 }]);
    expect(r).toEqual({ lines: [], removed: 1, capped: 0 });
    expect(await resolveBag([{ kind: "variant", variantId: "no-such-size", qty: 1 }])).toEqual({ lines: [], removed: 1, capped: 0 });
  });

  test("more than 50 lines are refused", async () => {
    const lines = Array.from({ length: 51 }, (_, i) => ({ kind: "variant", variantId: `v${i}`, qty: 1 }));
    expect((await post({ lines })).status).toBe(400);
    expect((await post({ lines: lines.slice(0, 50) })).status).toBe(200);
    for (const bad of [null, "x", { lines: "x" }, {}]) expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    const notJson = await POST(
      new Request("http://localhost/api/bag/resolve", { method: "POST", body: "{nope", headers: { "x-forwarded-for": "203.0.113.9" } }),
    );
    expect(notJson.status).toBe(400);
  });

  test("a streamed body over 20 KB with no Content-Length is refused with 413", async () => {
    const chunk = new TextEncoder().encode(" ".repeat(4096));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 100) return controller.close(); // 400 KB if it were read to the end
        sent++;
        controller.enqueue(chunk);
      },
    });
    const req = new Request("http://localhost/api/bag/resolve", {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.20" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(10); // stopped reading soon after the limit
  });

  test("the 61st request in a minute is refused with 429 and Retry-After", async () => {
    for (let i = 0; i < 60; i++) expect((await post({ lines: [] }, "198.51.100.4")).status, `request ${i + 1}`).toBe(200);
    const res = await post({ lines: [] }, "198.51.100.4");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(res.headers.get("cache-control")).toContain("no-store");
    // Another shopper is not affected.
    expect((await post({ lines: [] }, "198.51.100.5")).status).toBe(200);
  });
});

describe("limitRequest", () => {
  test("counts within a window and starts again when it ends", async () => {
    expect(await limitRequest("t:a", 2, 60_000)).toMatchObject({ ok: true });
    expect(await limitRequest("t:a", 2, 60_000)).toMatchObject({ ok: true });
    const refused = await limitRequest("t:a", 2, 60_000);
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
    // Columns hold UTC wall-clock times (no zone), as the app writes them, whatever the database's time zone.
    await db.$executeRawUnsafe(`UPDATE "RequestLimit" SET "windowStart" = (now() AT TIME ZONE 'UTC') - interval '2 minutes' WHERE key = 't:a'`);
    expect(await limitRequest("t:a", 2, 60_000)).toMatchObject({ ok: true });
    expect(await db.$queryRawUnsafe<{ count: number }[]>(`SELECT count FROM "RequestLimit" WHERE key = 't:a'`)).toEqual([{ count: 1 }]);
  });

  test("parallel requests cannot slip past the limit", async () => {
    const out = await Promise.all(Array.from({ length: 10 }, () => limitRequest("t:p", 4, 60_000)));
    expect(out.filter((o) => o.ok)).toHaveLength(4);
  });
});
