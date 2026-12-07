import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

const MEDIA = mkdtempSync(join(tmpdir(), "cf-inbox-"));
process.env.MEDIA_DIR = MEDIA;

const { mediaStorage } = await import("@/modules/media/storage");
const { createUploadSlot, receiveUpload, purgeStaleUploads } = await import("@/modules/media/uploads");
const { ALREADY_IN_INBOX, INBOX_FULL, INBOX_TAKEN } = await import("@/modules/media/inbox-rules");
const inbox = await import("@/modules/media/inbox");
const { createCoral } = await import("@/modules/livestock/service");
const { createProduct } = await import("@/modules/catalog/products");
const { seed } = await import("../../prisma/seed");
const { LocalStorage } = await import("@/modules/media/local-storage");
const { GET: previewGET } = await import("@/app/api/media/[...key]/route");
const { GET: publicGET } = await import("@/app/media/[...key]/route");
const { actorOf, createUser, db, headersFor, resetData, signIn } = await import("./helpers");

const LIME = readFileSync("public/photos/acropora-lime.jpg");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const tokenOf = (url: string) => url.split("/").pop()!;

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;

beforeEach(async () => {
  await resetData();
  owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Owner Lim" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam" });
});
afterAll(async () => {
  rmSync(MEDIA, { recursive: true, force: true });
  await db.$disconnect();
});

/** A batch made straight in the database (the service that starts one is tested below). */
const batchFor = async (u: U, at = new Date()) => (await db.inboxBatch.create({ data: { userId: u.id, fileCount: 1, createdAt: at } })).id;

const inboxSlot = (u: U, batchId: string, fileName = "IMG_0001.jpg", extra: { sha256?: string; size?: number; seq?: number } = {}) =>
  createUploadSlot(actorOf(u), {
    contentType: "image/jpeg",
    size: extra.size ?? LIME.length,
    inbox: { batchId, fileName, ...(extra.sha256 ? { sha256: extra.sha256 } : {}), ...(extra.seq !== undefined ? { seq: extra.seq } : {}) },
  });

/** Uploads a photo into the inbox and returns its upload id. */
async function toInbox(u: U, batchId: string, fileName = "IMG_0001.jpg", body: Buffer = LIME, seq?: number): Promise<string> {
  const s = await inboxSlot(u, batchId, fileName, { size: body.length, seq });
  if (!s.ok) throw new Error(s.error);
  const r = await receiveUpload(actorOf(u), tokenOf(s.uploadUrl), body, "image/jpeg");
  if (!r.ok) throw new Error(r.error);
  return s.uploadId;
}

describe("inbox uploads", () => {
  test("inbox uploads don't count toward the per-person 40", async () => {
    for (let i = 0; i < 40; i++) {
      const s = await createUploadSlot(actorOf(staff), { contentType: "image/jpeg", size: 100 });
      if (!s.ok) throw new Error(s.error);
    }
    expect((await createUploadSlot(actorOf(staff), { contentType: "image/jpeg", size: 100 })).ok).toBe(false);
    expect((await inboxSlot(staff, await batchFor(staff))).ok).toBe(true);
  });

  test("the inbox holds up to 2,000 photos", async () => {
    const batchId = await batchFor(owner);
    await db.pendingUpload.createMany({
      data: Array.from({ length: 2000 }, (_, i) => ({
        userId: owner.id,
        tokenHash: `t${i}`,
        contentType: "image/jpeg",
        maxBytes: 1,
        status: "READY" as const,
        keyBase: `uploads/x${i}`,
        width: 2000,
        height: 1500,
        inboxBatchId: batchId,
        fileName: `f${i}.jpg`,
        inboxHash: `h${i}`,
        expiresAt: new Date(),
      })),
    });
    expect(await inboxSlot(staff, await batchFor(staff))).toEqual({ ok: false, error: INBOX_FULL });
    // Form uploads are not affected by the inbox's limit.
    expect((await createUploadSlot(actorOf(staff), { contentType: "image/jpeg", size: 100 })).ok).toBe(true);
  });

  test("the same bytes are skipped: at the slot when the browser sends the hash, and on receipt", async () => {
    const batchId = await batchFor(staff);
    await toInbox(staff, batchId);
    expect(await inboxSlot(owner, await batchFor(owner), "copy.jpg", { sha256: sha(LIME) })).toEqual({ ok: false, error: ALREADY_IN_INBOX });
    const s = await inboxSlot(staff, batchId, "copy.jpg");
    if (!s.ok) throw new Error(s.error);
    expect(await receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), LIME, "image/jpeg")).toEqual({ ok: false, error: ALREADY_IN_INBOX });
    expect(await db.pendingUpload.findUnique({ where: { id: s.uploadId } })).toBeNull();
    expect(await db.pendingUpload.count({ where: { status: "READY" } })).toBe(1);
  });

  test("two identical uploads at once give one photo", async () => {
    const batchId = await batchFor(staff);
    const [a, b] = [await inboxSlot(staff, batchId, "a.jpg"), await inboxSlot(staff, batchId, "b.jpg")];
    if (!a.ok || !b.ok) throw new Error("slot");
    const results = await Promise.all([
      receiveUpload(actorOf(staff), tokenOf(a.uploadUrl), LIME, "image/jpeg"),
      receiveUpload(actorOf(staff), tokenOf(b.uploadUrl), LIME, "image/jpeg"),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: ALREADY_IN_INBOX });
    expect(await db.pendingUpload.count({ where: { status: "READY" } })).toBe(1);
  });

  test("a photo used from the inbox can be uploaded to the inbox again", async () => {
    const batchId = await batchFor(staff);
    const id = await toInbox(staff, batchId);
    await db.pendingUpload.update({ where: { id }, data: { status: "ATTACHED", inboxHash: null } });
    expect((await inboxSlot(staff, batchId, "again.jpg", { sha256: sha(LIME) })).ok).toBe(true);
  });

  test("a batch that isn't yours is refused", async () => {
    expect(await inboxSlot(staff, await batchFor(owner))).toEqual({ ok: false, error: "That upload batch isn't yours." });
    expect(await inboxSlot(staff, "no-such-batch")).toEqual({ ok: false, error: "That upload batch isn't yours." });
  });

  test("a disabled user gets no inbox slot", async () => {
    expect(
      (
        await createUploadSlot(actorOf(staff, { status: "DISABLED" }), {
          contentType: "image/jpeg",
          size: 100,
          inbox: { batchId: await batchFor(staff), fileName: "a.jpg" },
        })
      ).ok,
    ).toBe(false);
  });

  test("inbox photos survive the 24-hour clean-up; a form upload of the same age goes", async () => {
    const inboxId = await toInbox(staff, await batchFor(staff));
    const form = await createUploadSlot(actorOf(staff), { contentType: "image/jpeg", size: LIME.length });
    if (!form.ok) throw new Error(form.error);
    await receiveUpload(actorOf(staff), tokenOf(form.uploadUrl), LIME, "image/jpeg");
    await db.pendingUpload.updateMany({ data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    expect(await purgeStaleUploads()).toBe(1);
    expect(await db.pendingUpload.findUnique({ where: { id: inboxId } })).not.toBeNull();
    expect(await mediaStorage().get(`uploads/${inboxId}/400.jpg`)).not.toBeNull();
    expect(await db.pendingUpload.findUnique({ where: { id: form.uploadId } })).toBeNull();
  });

  test("an inbox upload records its file name and batch", async () => {
    const batchId = await batchFor(staff);
    const id = await toInbox(staff, batchId, "IMG_4821.jpg");
    expect(await db.pendingUpload.findUniqueOrThrow({ where: { id } })).toMatchObject({
      inboxBatchId: batchId,
      fileName: "IMG_4821.jpg",
      inboxHash: sha(LIME),
      status: "READY",
    });
  });
});

let shade = 0;
/** A different photo each time (the inbox skips repeats). */
const photo = () =>
  sharp({
    create: { width: 1200, height: 1000, channels: 3, background: { r: 20 + (shade % 200), g: 40 + ((shade * 7) % 200), b: 60 + ((shade++ * 13) % 190) } },
  })
    .jpeg()
    .toBuffer();
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};

describe("the inbox service", () => {
  let foxId: string, equipmentId: string;
  beforeEach(async () => {
    await seed(db);
    foxId = (await db.product.findUniqueOrThrow({ where: { slug: "fox-flame-acropora" } })).id;
    equipmentId = (await db.category.findFirstOrThrow({ where: { slug: "equipment", parentId: null } })).id;
  });
  const coral = (u: U, uploadIds: string[]) => createCoral(actorOf(u), { speciesId: foxId, priceCents: 8500, uploadIds, publish: false });
  const product = (u: U, uploadIds: string[]) =>
    createProduct(actorOf(u), { categoryId: equipmentId, name: "Inbox Pump", variants: [{ name: "One", priceCents: 1500, lowStockThreshold: 0 }], uploadIds });
  const add = async (u: U, batchId: string, name: string) => toInbox(u, batchId, name, await photo());

  test("starting a batch writes an audit row", async () => {
    const { batchId } = ok(await inbox.startInboxBatch(actorOf(staff), { files: 12 }));
    expect(await db.inboxBatch.findUniqueOrThrow({ where: { id: batchId } })).toMatchObject({ userId: staff.id, fileCount: 12 });
    expect(await db.auditLog.findFirst({ where: { action: "inbox.upload_started", entityId: batchId } })).toMatchObject({
      actorUserId: staff.id,
      after: { files: 12 },
    });
  });

  test("the inbox is shared, oldest batch first, then by file name", async () => {
    const a = ok(await inbox.startInboxBatch(actorOf(staff), { files: 2 })).batchId;
    await db.inboxBatch.update({ where: { id: a }, data: { createdAt: new Date(Date.now() - 60_000) } });
    const b = ok(await inbox.startInboxBatch(actorOf(owner), { files: 1 })).batchId;
    await add(owner, b, "0.jpg");
    await add(staff, a, "b.jpg");
    await add(staff, a, "a.jpg");
    const { photos } = ok(await inbox.listInbox(actorOf(owner)));
    expect(photos.map((p) => [p.fileName, p.addedBy])).toEqual([
      ["a.jpg", "Sam"],
      ["b.jpg", "Sam"],
      ["0.jpg", "Owner Lim"],
    ]);
    expect(photos[0]!.keyBase).toMatch(/^uploads\//);
    // A photo still being processed isn't listed.
    const s = await inboxSlot(staff, a, "c.jpg");
    if (!s.ok) throw new Error(s.error);
    expect(ok(await inbox.listInbox(actorOf(staff))).photos).toHaveLength(3);
  });

  test("a coral made from inbox photos takes them in tick order and empties the inbox", async () => {
    const b = ok(await inbox.startInboxBatch(actorOf(staff), { files: 2 })).batchId;
    const [p1, p2] = [await add(staff, b, "1.jpg"), await add(staff, b, "2.jpg")];
    const { code } = ok(await coral(owner, [p2, p1]));
    const s = await db.specimen.findUniqueOrThrow({ where: { code }, include: { images: { orderBy: { sortOrder: "asc" } } } });
    expect(s.images.map((i) => [i.r2KeyBase, i.isPrimary])).toEqual([
      [`uploads/${p2}`, true],
      [`uploads/${p1}`, false],
    ]);
    expect(ok(await inbox.listInbox(actorOf(staff))).photos).toEqual([]);
    expect(await db.pendingUpload.count({ where: { inboxHash: { not: null } } })).toBe(0);
    expect(await db.auditLog.findFirst({ where: { action: "inbox.photos_used" } })).toMatchObject({
      actorUserId: owner.id,
      after: { photos: 2, specimenId: s.id, ids: [p2, p1], fileNames: ["2.jpg", "1.jpg"] },
    });
  });

  test("another person's inbox photo can be used for a product, mixed with the person's own upload", async () => {
    const b = ok(await inbox.startInboxBatch(actorOf(staff), { files: 1 })).batchId;
    const p = await add(staff, b, "pump.jpg");
    const own = await createUploadSlot(actorOf(owner), { contentType: "image/jpeg", size: LIME.length });
    if (!own.ok) throw new Error(own.error);
    ok(await receiveUpload(actorOf(owner), tokenOf(own.uploadUrl), LIME, "image/jpeg"));
    const { id } = ok(await product(owner, [p, own.uploadId]));
    expect((await db.productImage.findMany({ where: { productId: id }, orderBy: { sortOrder: "asc" } })).map((i) => i.r2KeyBase)).toEqual([
      `uploads/${p}`,
      `uploads/${own.uploadId}`,
    ]);
  });

  test("someone else's form upload still can't be taken", async () => {
    const own = await createUploadSlot(actorOf(staff), { contentType: "image/jpeg", size: LIME.length });
    if (!own.ok) throw new Error(own.error);
    ok(await receiveUpload(actorOf(staff), tokenOf(own.uploadUrl), LIME, "image/jpeg"));
    expect(await product(owner, [own.uploadId])).toEqual({ ok: false, error: "Some photos are no longer available. Upload them again." });
  });

  test("two people using one inbox photo at once: exactly one item gets it", async () => {
    const b = ok(await inbox.startInboxBatch(actorOf(staff), { files: 1 })).batchId;
    const p = await add(staff, b, "one.jpg");
    const [c, pr] = await Promise.all([coral(owner, [p]), product(staff, [p])]);
    expect([c.ok, pr.ok].filter(Boolean)).toHaveLength(1);
    expect((c.ok ? pr : c) as unknown).toEqual({ ok: false, error: INBOX_TAKEN });
    expect(await db.productImage.count({ where: { r2KeyBase: `uploads/${p}` } })).toBe(1);
    // The refused save made nothing.
    if (c.ok) expect(await db.product.count({ where: { name: "Inbox Pump" } })).toBe(0);
    else expect(await db.specimen.count({ where: { images: { some: { r2KeyBase: `uploads/${p}` } } } })).toBe(0);
  });

  test("a photo already used is refused with the inbox's words", async () => {
    const b = ok(await inbox.startInboxBatch(actorOf(staff), { files: 1 })).batchId;
    const p = await add(staff, b, "one.jpg");
    ok(await coral(owner, [p]));
    expect(await product(staff, [p])).toEqual({ ok: false, error: INBOX_TAKEN });
  });

  test("delete removes the photos and their files with an audit row; a used photo isn't deleted", async () => {
    const b = ok(await inbox.startInboxBatch(actorOf(staff), { files: 2 })).batchId;
    const [p1, p2] = [await add(staff, b, "1.jpg"), await add(staff, b, "2.jpg")];
    ok(await coral(owner, [p2]));
    expect(await inbox.deleteInboxPhotos(actorOf(owner), { ids: [p1, p2] })).toEqual({ ok: true, deleted: 1 });
    expect(await db.pendingUpload.findUnique({ where: { id: p1 } })).toBeNull();
    expect(await mediaStorage().get(`uploads/${p1}/400.jpg`)).toBeNull();
    expect(await mediaStorage().get(`uploads/${p2}/400.jpg`)).not.toBeNull();
    expect(await db.auditLog.findFirst({ where: { action: "inbox.photos_deleted" } })).toMatchObject({
      actorUserId: owner.id,
      after: { deleted: 1, ids: [p1], fileNames: ["1.jpg"] },
    });
  });

  test("delete carries on when photo storage can't delete the files", async () => {
    const b = ok(await inbox.startInboxBatch(actorOf(staff), { files: 1 })).batchId;
    const p = await add(staff, b, "1.jpg");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const flaky = vi.spyOn(LocalStorage.prototype, "delete").mockRejectedValue(new Error("Photo storage DELETE failed with status 503"));
    try {
      expect(await inbox.deleteInboxPhotos(actorOf(staff), { ids: [p] })).toEqual({ ok: true, deleted: 1 });
      expect(await db.pendingUpload.findUnique({ where: { id: p } })).toBeNull();
      expect(errors.mock.calls.map((c) => c.join(" ")).join("\n")).toContain(`uploads/${p}`);
    } finally {
      flaky.mockRestore();
      errors.mockRestore();
    }
  });

  test("delete only touches inbox photos, never someone's form upload", async () => {
    const own = await createUploadSlot(actorOf(staff), { contentType: "image/jpeg", size: LIME.length });
    if (!own.ok) throw new Error(own.error);
    ok(await receiveUpload(actorOf(staff), tokenOf(own.uploadUrl), LIME, "image/jpeg"));
    expect(await inbox.deleteInboxPhotos(actorOf(owner), { ids: [own.uploadId] })).toEqual({ ok: true, deleted: 0 });
    expect(await db.pendingUpload.findUnique({ where: { id: own.uploadId } })).not.toBeNull();
  });

  test("inboxPhotosFor keeps the tick order and counts the ones gone", async () => {
    const b = ok(await inbox.startInboxBatch(actorOf(staff), { files: 3 })).batchId;
    const [p1, p2, p3] = [await add(staff, b, "1.jpg"), await add(staff, b, "2.jpg"), await add(staff, b, "3.jpg")];
    ok(await inbox.deleteInboxPhotos(actorOf(staff), { ids: [p2] }));
    expect(await inbox.inboxPhotosFor(actorOf(owner), [p3, p2, p1])).toEqual({
      ok: true,
      photos: [
        { id: p3, keyBase: `uploads/${p3}` },
        { id: p1, keyBase: `uploads/${p1}` },
      ],
      missing: 1,
    });
  });

  test("without catalog.edit (a disabled account) nothing is allowed", async () => {
    const off = actorOf(staff, { status: "DISABLED" });
    expect((await inbox.startInboxBatch(off, { files: 1 })).ok).toBe(false);
    expect((await inbox.listInbox(off)).ok).toBe(false);
    expect((await inbox.deleteInboxPhotos(off, { ids: ["x"] })).ok).toBe(false);
    expect((await inbox.inboxPhotosFor(off, ["x"])).ok).toBe(false);
  });
});

describe("review fixes", () => {
  test("a photo stuck in processing (the app restarted) is cleared after an hour, with its files and its place", async () => {
    const batchId = await batchFor(staff);
    const stuck = await toInbox(staff, batchId, "stuck.jpg");
    const fresh = await toInbox(staff, batchId, "fresh.jpg", await sharp(LIME).rotate(90).jpeg().toBuffer());
    // What a crash between the claim and the end of processing leaves: READY with no size yet.
    await db.pendingUpload.updateMany({ where: { id: { in: [stuck, fresh] } }, data: { width: null, height: null } });
    await db.pendingUpload.update({ where: { id: stuck }, data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    await db.pendingUpload.update({ where: { id: fresh }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } });
    expect(await purgeStaleUploads()).toBe(1);
    expect(await db.pendingUpload.findUnique({ where: { id: stuck } })).toBeNull();
    expect(await mediaStorage().get(`uploads/${stuck}/400.jpg`)).toBeNull();
    expect(await db.pendingUpload.findUnique({ where: { id: fresh } })).not.toBeNull();
    // The same file can now go into the inbox again.
    expect((await inboxSlot(staff, batchId, "again.jpg", { sha256: sha(LIME) })).ok).toBe(true);
  });

  test("a delete takes at most 100 photos at a time", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `id${i}`);
    expect(await inbox.deleteInboxPhotos(actorOf(staff), { ids })).toEqual({ ok: false, error: "Delete up to 100 photos at a time." });
  });

  test("within one upload the order is the browser's (IMG_9 before IMG_10), not plain text order", async () => {
    const batchId = await batchFor(staff);
    await toInbox(staff, batchId, "IMG_10.jpg", LIME, 1);
    await toInbox(staff, batchId, "IMG_9.jpg", await sharp(LIME).rotate(90).jpeg().toBuffer(), 0);
    expect(ok(await inbox.listInbox(actorOf(staff))).photos.map((p) => p.fileName)).toEqual(["IMG_9.jpg", "IMG_10.jpg"]);
  });
});

describe("where inbox photos can be seen", () => {
  const get = (route: typeof previewGET, base: string, keyBase: string, headers?: Headers) =>
    route(new Request(`http://localhost:3000${base}/${keyBase}/400.webp`, headers ? { headers } : {}), {
      params: Promise.resolve({ key: [...keyBase.split("/"), "400.webp"] }),
    });

  test("the admin preview needs a signed-in person with catalog.edit", async () => {
    const id = await toInbox(staff, await batchFor(staff));
    expect((await get(previewGET, "/api/media", `uploads/${id}`)).status).toBe(404);
    const { cookie } = await signIn("staff@example.test");
    const res = await get(previewGET, "/api/media", `uploads/${id}`, headersFor(cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
  });

  test("the shop's photo address never serves an inbox photo", async () => {
    const id = await toInbox(staff, await batchFor(staff));
    const res = await get(publicGET, "/media", `uploads/${id}`);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
