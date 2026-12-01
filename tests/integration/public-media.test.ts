import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { seed } from "../../prisma/seed";
import { GET } from "@/app/media/[...key]/route";
import { db, resetData } from "./helpers";

const SITE = "http://localhost:3000";
const IMMUTABLE = "public, max-age=31536000, immutable";

/** Calls the route as Next.js would for /media/<key>. */
const get = (key: string | string[]) => {
  const parts = Array.isArray(key) ? key : key.split("/");
  return GET(new Request(`${SITE}/media/${parts.join("/")}`), { params: Promise.resolve({ key: parts }) });
};
const keyOfCoral = async (code: string) => (await db.productImage.findFirstOrThrow({ where: { specimen: { code } }, orderBy: { sortOrder: "asc" } })).r2KeyBase;
const keyOfProduct = async (slug: string) =>
  (await db.productImage.findFirstOrThrow({ where: { product: { slug } }, orderBy: { sortOrder: "asc" } })).r2KeyBase;

async function expectNotFound(res: Response, what: string) {
  expect(res.status, what).toBe(404);
  // Never cached publicly: a CDN must not keep a 404 that turns into a photo once the item is published.
  expect(res.headers.get("cache-control") ?? "", what).not.toMatch(/public|immutable|max-age/);
}

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

describe("public photo route", () => {
  test("the photo route serves visible photos with immutable caching and 404s drafts and unsafe keys", async () => {
    const lime = await keyOfCoral("CF-SPS-0146");
    const webp = await get(`${lime}/1000.webp`);
    expect(webp.status).toBe(200);
    expect(webp.headers.get("content-type")).toBe("image/webp");
    expect(webp.headers.get("cache-control")).toBe(IMMUTABLE);
    const meta = await sharp(Buffer.from(await webp.arrayBuffer())).metadata();
    expect([meta.format, meta.width]).toEqual(["webp", 1000]);

    const jpg = await get(`${lime}/400.jpg`);
    expect([jpg.status, jpg.headers.get("content-type"), jpg.headers.get("cache-control")]).toEqual([200, "image/jpeg", IMMUTABLE]);

    // A product's photo, and a sold coral's (sold corals still show behind "Show sold").
    const tang = await keyOfProduct("regal-blue-tang");
    expect((await get(`${tang}/600.webp`)).status).toBe(200);
    await db.specimen.update({ where: { code: "CF-LPS-0089" }, data: { status: "SOLD", soldAt: new Date(), soldChannel: "IN_STORE" } });
    expect((await get(`${await keyOfCoral("CF-LPS-0089")}/600.jpg`)).status).toBe(200);

    // Drafts, unavailable corals, archived species and products that can't be bought: 404.
    await db.specimen.update({ where: { code: "CF-SPS-0146" }, data: { status: "DRAFT" } });
    await expectNotFound(await get(`${lime}/1000.webp`), "draft coral");
    await db.specimen.update({ where: { code: "CF-SPS-0145" }, data: { status: "UNAVAILABLE", unavailableReason: "HOLD" } });
    await expectNotFound(await get(`${await keyOfCoral("CF-SPS-0145")}/1000.webp`), "unavailable coral");
    await db.product.update({ where: { slug: "yellow-purple-acropora" }, data: { status: "ARCHIVED" } });
    await expectNotFound(await get(`${await keyOfCoral("CF-SPS-0144")}/1000.webp`), "archived species");
    await db.product.update({ where: { slug: "regal-blue-tang" }, data: { status: "DRAFT" } });
    await expectNotFound(await get(`${tang}/600.webp`), "draft product");
    const skimmer = await db.product.findUniqueOrThrow({ where: { slug: "nyos-quantum-protein-skimmer" } });
    await db.productVariant.updateMany({ where: { productId: skimmer.id }, data: { status: "ARCHIVED" } });
    await expectNotFound(await get(`${await keyOfProduct("nyos-quantum-protein-skimmer")}/600.webp`), "no active size");

    // Unsafe or unknown keys: 404, and the file system is never reached outside the media folder.
    const chalice = await keyOfCoral("CF-LPS-0090");
    for (const key of [
      ["..", ".env"],
      ["..", "..", "package.json"],
      ["seed", "..", "..", ".env", "1000.jpg"],
      [...chalice.split("/"), "..", "..", "x", "1000.jpg"],
      [".", ...chalice.split("/"), "1000.jpg"],
      `${chalice}/full.jpg`, // the full-size original isn't public
      `${chalice}/photo.json`,
      `${chalice}/1000.png`,
      `${chalice}/123.webp`, // not a size we make
      `${chalice}/01000.webp`,
      `${chalice}/1000.webp/x`,
      chalice,
      "seed/not-a-photo/1000.webp",
      "uploads/abc/1000.webp",
      `${chalice.toUpperCase()}/1000.webp`,
      `${chalice}%2F..%2F..%2F.env/1000.webp`,
      `${chalice}/1000.webp `,
    ]) {
      await expectNotFound(await get(key), Array.isArray(key) ? key.join("/") : key);
    }
  });

  test("any query string is a 404 that never reads photo storage, so it can't get past the CDN cache (security review L6)", async () => {
    const lime = await keyOfCoral("CF-SPS-0146");
    const parts = `${lime}/1000.webp`.split("/");
    const { LocalStorage } = await import("@/modules/media/local-storage");
    const { vi } = await import("vitest");
    const reads = vi.spyOn(LocalStorage.prototype, "get");
    try {
      for (const q of ["?n=1", "?", "?v=2&w=400", "?1"]) {
        const res = await GET(new Request(`${SITE}/media/${parts.join("/")}${q}`), { params: Promise.resolve({ key: parts }) });
        await expectNotFound(res, q);
      }
      expect(reads).not.toHaveBeenCalled();
      expect((await get(parts)).status).toBe(200);
    } finally {
      reads.mockRestore();
    }
    // The shop's own photo addresses never carry one.
    const { mediaUrl } = await import("@/modules/media/widths");
    expect(mediaUrl(lime, 1000, "webp")).toBe(`/media/${lime}/1000.webp`);
  });

  test("photo storage failing is a 503 that nobody caches, never a cacheable error (re-review N8)", async () => {
    const lime = await keyOfCoral("CF-SPS-0146");
    const { LocalStorage } = await import("@/modules/media/local-storage");
    const { vi } = await import("vitest");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = vi.spyOn(LocalStorage.prototype, "get").mockRejectedValue(new Error("Photo storage GET x failed with status 404 (NoSuchBucket)"));
    try {
      const res = await get(`${lime}/1000.webp`);
      expect([res.status, res.headers.get("cache-control")]).toEqual([503, "no-store"]);
      expect(errors.mock.calls.map((c) => c.join(" ")).join("\n")).toContain(`[media] serving ${lime}/1000.webp failed`);
    } finally {
      down.mockRestore();
      errors.mockRestore();
    }
  });

  test("a size larger than a small original is served from the full-size copy", async () => {
    // hammer-green.jpg is 1280 px wide: no 1600 px copy was made (photos are never enlarged).
    const hammer = await keyOfCoral("CF-LPS-0089");
    const res = await get(`${hammer}/1600.webp`);
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, IMMUTABLE]);
    expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(1280);
    // A size the photo does have is never swapped for the original.
    expect((await sharp(Buffer.from(await (await get(`${hammer}/1000.jpg`)).arrayBuffer())).metadata()).width).toBe(1000);
  });
});
