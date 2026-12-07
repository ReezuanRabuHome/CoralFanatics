import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "vitest";

const MEDIA = mkdtempSync(join(tmpdir(), "cf-inbox-"));
process.env.MEDIA_DIR = MEDIA;

const { mediaStorage } = await import("@/modules/media/storage");
const { createUploadSlot, receiveUpload, purgeStaleUploads } = await import("@/modules/media/uploads");
const { ALREADY_IN_INBOX, INBOX_FULL } = await import("@/modules/media/inbox-rules");
const { actorOf, createUser, db, resetData } = await import("./helpers");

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

const inboxSlot = (u: U, batchId: string, fileName = "IMG_0001.jpg", extra: { sha256?: string; size?: number } = {}) =>
  createUploadSlot(actorOf(u), {
    contentType: "image/jpeg",
    size: extra.size ?? LIME.length,
    inbox: { batchId, fileName, ...(extra.sha256 ? { sha256: extra.sha256 } : {}) },
  });

/** Uploads a photo into the inbox and returns its upload id. */
async function toInbox(u: U, batchId: string, fileName = "IMG_0001.jpg", body: Buffer = LIME): Promise<string> {
  const s = await inboxSlot(u, batchId, fileName, { size: body.length });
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
