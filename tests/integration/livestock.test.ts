import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const MEDIA = mkdtempSync(join(tmpdir(), "cf-livestock-"));
process.env.MEDIA_DIR = MEDIA;

const { seed } = await import("../../prisma/seed");
const svc = await import("@/modules/livestock/service");
const { createSpecies, getSpecies, updateSpecies } = await import("@/modules/catalog/species");
const { createCategory, setCategoryCode } = await import("@/modules/catalog/categories");
const { createUploadSlot, receiveUpload } = await import("@/modules/media/uploads");
const { LocalStorage } = await import("@/modules/media/local-storage");
const { mediaStorage } = await import("@/modules/media/storage");
const { purgeStaleUploads } = await import("@/modules/media/uploads");
const { actorOf, createUser, db, resetData } = await import("./helpers");

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, dev: U, staff: U;
let PHOTO: Buffer;

/** A processed photo waiting in the user's holding area. */
async function upload(u: U): Promise<string> {
  const s = await createUploadSlot(actorOf(u), { contentType: "image/jpeg", size: PHOTO.length });
  if (!s.ok) throw new Error(s.error);
  const r = await receiveUpload(actorOf(u), s.uploadUrl.split("/").pop()!, PHOTO, "image/jpeg");
  if (!r.ok) throw new Error(r.error);
  return r.uploadId;
}
const speciesId = async (slug: string) => (await db.product.findUniqueOrThrow({ where: { slug } })).id;
const coral = (code: string) => db.specimen.findUniqueOrThrow({ where: { code } });
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};

beforeAll(async () => {
  PHOTO = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: "#3366aa" } })
    .jpeg()
    .toBuffer();
});
beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  dev = await createUser({ email: "dev@example.test", role: "DEVELOPER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(async () => {
  rmSync(MEDIA, { recursive: true, force: true });
  await db.$disconnect();
});

describe("IDs", () => {
  test("20 corals created at once get 20 different, consecutive IDs", async () => {
    const id = await speciesId("fox-flame-acropora");
    const results = await Promise.all(
      Array.from({ length: 20 }, () => svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 8500, uploadIds: [], publish: false })),
    );
    const codes = results.map((r) => ok(r).code).sort();
    expect(codes).toEqual(Array.from({ length: 20 }, (_, i) => `CF-SPS-${String(147 + i).padStart(4, "0")}`));
  });

  test("creating a coral waits for the species' row lock, so a concurrent archive can't slip past", async () => {
    const id = await speciesId("fox-flame-acropora");
    let created: ReturnType<typeof svc.createCoral> | undefined;
    let finished = false;
    await db.$transaction(async (tx) => {
      // What an archive's plain UPDATE holds: it doesn't block a foreign-key check, but it does block a share lock.
      await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id} FOR NO KEY UPDATE`;
      created = svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 8500, uploadIds: [], publish: false }).then((r) => {
        finished = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 600));
      expect(finished).toBe(false);
    });
    expect(ok(await created!).code).toMatch(/^CF-SPS-/);
  });

  test("categories don't share numbers", async () => {
    const r = ok(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("ricordea-yuma"), priceCents: 12000, uploadIds: [], publish: false }));
    expect(r.code).toBe("CF-SFT-0053");
    expect((await db.specimenSequence.findUniqueOrThrow({ where: { prefix: "SPS" } })).nextValue).toBe(147);
  });

  test("moving a species to another category keeps existing IDs; new corals use the new code", async () => {
    const id = await speciesId("fox-flame-acropora");
    const first = ok(await svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 8500, uploadIds: [], publish: false }));
    const sp = ok(await getSpecies(actorOf(owner), id)).species;
    const lps = await db.category.findFirstOrThrow({ where: { specimenCode: "LPS" } });
    ok(await updateSpecies(actorOf(owner), { ...sp, categoryId: lps.id }));
    expect((await coral(first.code)).code).toBe(first.code);
    const next = ok(await svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 8500, uploadIds: [], publish: false }));
    expect(next.code).toBe("CF-LPS-0091");
  });
});

describe("races", () => {
  test("changing a code while a coral is created: the coral's ID uses the code the category ends with, or the change is refused", async () => {
    const corals = await db.category.findFirstOrThrow({ where: { slug: "corals", parentId: null } });
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (let round = 0; round < 20; round++) {
      const first = `Q${letters[round]}A`;
      const second = `Q${letters[round]}B`;
      const c = ok(await createCategory(actorOf(owner), { parentId: corals.id, name: `Round ${round}`, code: first }));
      const sp = ok(
        await createSpecies(actorOf(owner), { name: `Species ${round}`, categoryId: c.id, care: {}, colourTags: [], description: "", highlights: [] }),
      );
      const [change, made] = await Promise.all([
        setCategoryCode(actorOf(owner), { id: c.id, code: second }),
        svc.createCoral(actorOf(staff), { speciesId: sp.id, priceCents: 5000, uploadIds: [], publish: false }),
      ]);
      const finalCode = (await db.category.findUniqueOrThrow({ where: { id: c.id } })).specimenCode;
      expect(finalCode).toBe(change.ok ? second : first);
      expect(ok(made).code.split("-")[1]).toBe(finalCode);
    }
  });
});

describe("statuses", () => {
  test("two simultaneous in-store sales of one coral: exactly one succeeds", async () => {
    const [a, b] = await Promise.all([
      svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markSoldInStore" }),
      svc.changeCoralStatus(actorOf(owner), { code: "CF-SPS-0142", action: "markSoldInStore" }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await db.inventoryMovement.count({ where: { type: "SALE_IN_STORE" } })).toBe(1);
  });

  test("a coral in a checkout can't be marked sold, and the message names the order", async () => {
    const r = await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0139", action: "markSoldInStore" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("CF-10043");
  });

  test("an in-store sale records the price paid", async () => {
    ok(await svc.changeCoralStatus(actorOf(owner), { code: "CF-SPS-0142", action: "markSoldInStore", salePriceCents: 8000 }));
    expect(await coral("CF-SPS-0142")).toMatchObject({ status: "SOLD", soldChannel: "IN_STORE", soldPriceCents: 8000 });
    expect(await db.inventoryMovement.findFirstOrThrow({ where: { type: "SALE_IN_STORE" } })).toMatchObject({
      amountCents: 8000,
      fromStatus: "AVAILABLE",
      toStatus: "SOLD",
      userId: owner.id,
    });
  });

  test("the sale price defaults to the listed price", async () => {
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markSoldInStore" }));
    expect((await coral("CF-SPS-0142")).soldPriceCents).toBe(8500);
  });

  test("only an Owner can undo an in-store sale; the ID stays and the sale is cleared", async () => {
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markSoldInStore" }));
    expect((await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "undoSale", note: "Wrong coral" })).ok).toBe(false);
    expect((await svc.changeCoralStatus(actorOf(dev), { code: "CF-SPS-0142", action: "undoSale", note: "Wrong coral" })).ok).toBe(false);
    expect(await svc.changeCoralStatus(actorOf(owner), { code: "CF-SPS-0142", action: "undoSale" })).toEqual({
      ok: false,
      error: "Say why you're undoing this.",
    });
    ok(await svc.changeCoralStatus(actorOf(owner), { code: "CF-SPS-0142", action: "undoSale", note: "Tapped the wrong coral" }));
    expect(await coral("CF-SPS-0142")).toMatchObject({ code: "CF-SPS-0142", status: "AVAILABLE", soldChannel: null, soldAt: null, soldPriceCents: null });
    expect(await db.inventoryMovement.findFirstOrThrow({ where: { type: "REVERSAL" } })).toMatchObject({
      reason: "Tapped the wrong coral",
      fromStatus: "SOLD",
      toStatus: "AVAILABLE",
    });
    expect(await db.auditLog.count({ where: { action: "coral.sale_undone" } })).toBe(1);
  });

  test("an online sale can't be undone here", async () => {
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { status: "SOLD", soldChannel: "ONLINE", soldAt: new Date() } });
    expect(await svc.changeCoralStatus(actorOf(owner), { code: "CF-SPS-0142", action: "undoSale", note: "x" })).toEqual({
      ok: false,
      error: "Online sales can't be undone here.",
    });
  });

  test("a lost coral is recorded as a loss, and only an Owner can restore it", async () => {
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markUnavailable", reason: "LOST" }));
    expect((await db.inventoryMovement.findFirstOrThrow({ where: { specimen: { code: "CF-SPS-0142" } } })).type).toBe("LIVESTOCK_LOSS");
    expect((await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "makeAvailable" })).ok).toBe(false);
    ok(await svc.changeCoralStatus(actorOf(owner), { code: "CF-SPS-0142", action: "undoLost", note: "Found it in the sump" }));
    expect(await coral("CF-SPS-0142")).toMatchObject({ status: "AVAILABLE", unavailableReason: null });
  });

  test("a draft can't reach the shop through Unavailable → Make available (Staff with publishing off)", async () => {
    await db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { publish: false } },
      create: { key: "staffPermissions", value: { publish: false } },
    });
    const r = ok(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("hammer-coral"), priceCents: 12000, uploadIds: [], publish: false }));
    ok(await svc.changeCoralStatus(actorOf(staff), { code: r.code, action: "markUnavailable", reason: "HOLD" }));
    expect(ok(await svc.changeCoralStatus(actorOf(staff), { code: r.code, action: "makeAvailable" })).status).toBe("DRAFT");
    ok(await svc.changeCoralStatus(actorOf(staff), { code: r.code, action: "markUnavailable", reason: "LOST" }));
    expect(ok(await svc.changeCoralStatus(actorOf(owner), { code: r.code, action: "undoLost", note: "Found it" })).status).toBe("DRAFT");
    const c = await coral(r.code);
    expect(c).toMatchObject({ status: "DRAFT", firstPublishedAt: null, publishedAt: null });
    // Still a never-published draft: Staff may still discard it.
    ok(await svc.discardDraft(actorOf(staff), { code: r.code }));
  });

  test("an archived species' corals can't be put on sale", async () => {
    const id = await speciesId("hammer-coral");
    const r = ok(await svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 12000, uploadIds: [await upload(staff)], publish: false }));
    const held = ok(await svc.createCoral(actorOf(owner), { speciesId: id, priceCents: 12000, uploadIds: [await upload(owner)], publish: true }));
    ok(await svc.changeCoralStatus(actorOf(staff), { code: held.code, action: "markUnavailable", reason: "QUARANTINE" }));
    await db.product.update({ where: { id }, data: { status: "ARCHIVED" } });
    expect(await svc.changeCoralStatus(actorOf(owner), { code: r.code, action: "publish" })).toEqual({ ok: false, error: "This species is archived." });
    expect(await svc.changeCoralStatus(actorOf(owner), { code: held.code, action: "makeAvailable" })).toEqual({
      ok: false,
      error: "This species is archived.",
    });
    expect((await coral(held.code)).status).toBe("UNAVAILABLE");
  });

  test("the same photo can't be added twice", async () => {
    const u = await upload(staff);
    expect(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("hammer-coral"), priceCents: 12000, uploadIds: [u, u], publish: false })).toEqual(
      {
        ok: false,
        error: "Each photo can only be added once.",
      },
    );
    expect(await svc.addCoralPhotos(actorOf(staff), { code: "CF-SPS-0143", uploadIds: [u, u] })).toEqual({
      ok: false,
      error: "Each photo can only be added once.",
    });
    expect((await db.pendingUpload.findUniqueOrThrow({ where: { id: u } })).status).toBe("READY");
  });

  test("publishing needs a photo, then sets the first-published date", async () => {
    const r = ok(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("hammer-coral"), priceCents: 12000, uploadIds: [], publish: false }));
    expect(await svc.changeCoralStatus(actorOf(staff), { code: r.code, action: "publish" })).toEqual({
      ok: false,
      error: "Add at least one photo before publishing.",
    });
    ok(await svc.addCoralPhotos(actorOf(staff), { code: r.code, uploadIds: [await upload(staff)] }));
    // Staff publish new corals with "Publish" alone (the owner's decision, 2 Dec).
    ok(await svc.changeCoralStatus(actorOf(staff), { code: r.code, action: "publish" }));
    const c = await coral(r.code);
    expect(c.status).toBe("AVAILABLE");
    expect(c.firstPublishedAt).not.toBeNull();
  });

  test("create-and-publish attaches the photos in order, the first as main photo", async () => {
    const ids = [await upload(owner), await upload(owner)];
    const r = ok(
      await svc.createCoral(actorOf(owner), {
        speciesId: await speciesId("hammer-coral"),
        priceCents: 12000,
        sizeNote: "6 cm",
        notes: "Two heads",
        uploadIds: ids,
        publish: true,
      }),
    );
    const images = await db.productImage.findMany({ where: { specimen: { code: r.code } }, orderBy: { sortOrder: "asc" } });
    expect(images.map((i) => [i.isPrimary, i.r2KeyBase, i.altText])).toEqual([
      [true, `uploads/${ids[0]}`, `Hammer Coral ${r.code}`],
      [false, `uploads/${ids[1]}`, `Hammer Coral ${r.code}`],
    ]);
    expect(await coral(r.code)).toMatchObject({ status: "AVAILABLE", sizeNote: "6 cm", specimenNotes: "Two heads" });
  });

  test("another user's uploads can't be attached", async () => {
    const id = await upload(owner);
    expect(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("hammer-coral"), priceCents: 100, uploadIds: [id], publish: false })).toEqual({
      ok: false,
      error: "Some photos are no longer available. Upload them again.",
    });
  });

  test("every status change writes one movement and one audit row", async () => {
    await db.auditLog.deleteMany();
    await db.inventoryMovement.deleteMany({ where: { specimenId: { not: null } } });
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "unpublish" }));
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markUnavailable", reason: "HOLD" }));
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "makeAvailable" }));
    expect(await db.inventoryMovement.count({ where: { specimenId: { not: null } } })).toBe(3);
    expect((await db.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map((a) => a.action)).toEqual([
      "coral.unpublished",
      "coral.marked_unavailable",
      "coral.made_available",
    ]);
  });
});

/**
 * Staff without "Change prices" (the default). The owner decided on 2 Dec that Staff publish new corals with "Publish"
 * alone; the rest of security review L4 stays: a published coral's price, and an in-store sale at another price, need
 * "Change prices".
 */
describe("Staff without Change prices", () => {
  const OTHER_PRICE = "Ask the Owner to record a different price: you can't change prices.";
  const pricesOn = () =>
    db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { viewRevenue: false, publish: true, changePrices: true } },
      create: { key: "staffPermissions", value: { viewRevenue: false, publish: true, changePrices: true } },
    });

  test("create and publish a new priced coral, or publish a draft they priced; its price is then the Owner's", async () => {
    const id = await speciesId("hammer-coral");
    const now = ok(await svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 12000, uploadIds: [await upload(staff)], publish: true }));
    expect(await coral(now.code)).toMatchObject({ status: "AVAILABLE", priceCents: 12000 });
    const draft = ok(await svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 12000, uploadIds: [await upload(staff)], publish: false }));
    ok(await svc.updateCoral(actorOf(staff), { code: draft.code, priceCents: 13000 }));
    ok(await svc.changeCoralStatus(actorOf(staff), { code: draft.code, action: "publish" }));
    expect(await coral(draft.code)).toMatchObject({ status: "AVAILABLE", priceCents: 13000 });
    expect((await coral(draft.code)).firstPublishedAt).not.toBeNull();
    expect(await svc.updateCoral(actorOf(staff), { code: draft.code, priceCents: 1 })).toEqual({ ok: false, error: "Ask the Owner to change prices." });
  });

  test("with Publish off, Staff can't publish a new coral even with a price set", async () => {
    await db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { viewRevenue: false, publish: false, changePrices: false } },
      create: { key: "staffPermissions", value: { viewRevenue: false, publish: false, changePrices: false } },
    });
    const id = await speciesId("hammer-coral");
    expect(await svc.createCoral(actorOf(staff), { speciesId: id, priceCents: 12000, uploadIds: [await upload(staff)], publish: true })).toEqual({
      ok: false,
      error: "You don't have permission to publish.",
    });
  });

  test("an in-store sale is recorded at the coral's own price only", async () => {
    expect(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markSoldInStore", salePriceCents: 1 })).toEqual({
      ok: false,
      error: OTHER_PRICE,
    });
    expect((await coral("CF-SPS-0142")).status).toBe("AVAILABLE");
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markSoldInStore", salePriceCents: 8500 }));
    expect((await coral("CF-SPS-0142")).soldPriceCents).toBe(8500);
    ok(await svc.changeCoralStatus(actorOf(owner), { code: "CF-SPS-0143", action: "markSoldInStore", salePriceCents: 7000 }));
    await pricesOn();
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0145", action: "markSoldInStore", salePriceCents: 7000 }));
  });
});

describe("editing", () => {
  test("staff can't change the price of a published coral", async () => {
    expect(await svc.updateCoral(actorOf(staff), { code: "CF-SPS-0142", priceCents: 1 })).toEqual({ ok: false, error: "Ask the Owner to change prices." });
    ok(await svc.updateCoral(actorOf(owner), { code: "CF-SPS-0142", priceCents: 9000 }));
    expect((await coral("CF-SPS-0142")).priceCents).toBe(9000);
  });

  test("staff can change the price of a never-published draft", async () => {
    const r = ok(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("hammer-coral"), priceCents: 12000, uploadIds: [], publish: false }));
    ok(await svc.updateCoral(actorOf(staff), { code: r.code, priceCents: 11000, sizeNote: "5 cm" }));
    expect(await coral(r.code)).toMatchObject({ priceCents: 11000, sizeNote: "5 cm" });
  });

  test("sold or reserved corals can't be edited", async () => {
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markSoldInStore" }));
    expect(await svc.updateCoral(actorOf(owner), { code: "CF-SPS-0142", notes: "x" })).toEqual({
      ok: false,
      error: "This coral is sold or in a checkout and can't be edited.",
    });
    expect((await svc.updateCoral(actorOf(owner), { code: "CF-SPS-0139", notes: "x" })).ok).toBe(false);
  });

  test("prices are whole cents and not negative", async () => {
    expect((await svc.updateCoral(actorOf(owner), { code: "CF-SPS-0142", priceCents: -5 })).ok).toBe(false);
    expect((await svc.updateCoral(actorOf(owner), { code: "CF-SPS-0142", priceCents: 10.5 })).ok).toBe(false);
  });
});

describe("drafts, duplicates and photos", () => {
  test("a never-published draft can be discarded; its ID is skipped", async () => {
    const r = ok(
      await svc.createCoral(actorOf(staff), {
        speciesId: await speciesId("hammer-coral"),
        priceCents: 12000,
        uploadIds: [await upload(staff)],
        publish: false,
      }),
    );
    ok(await svc.discardDraft(actorOf(staff), { code: r.code }));
    expect(await db.specimen.findUnique({ where: { code: r.code } })).toBeNull();
    const next = ok(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("hammer-coral"), priceCents: 12000, uploadIds: [], publish: false }));
    expect(next.code).not.toBe(r.code);
  });

  test("photo storage failing after the change has committed doesn't turn it into an error (R2 review minor 4)", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = vi.spyOn(LocalStorage.prototype, "delete").mockRejectedValue(new Error("Photo storage DELETE failed: R2 could not be reached"));
    try {
      const r = ok(
        await svc.createCoral(actorOf(owner), {
          speciesId: await speciesId("hammer-coral"),
          priceCents: 12000,
          uploadIds: [await upload(owner), await upload(owner)],
          publish: false,
        }),
      );
      const [img] = await db.productImage.findMany({ where: { specimen: { code: r.code } }, orderBy: { sortOrder: "asc" } });
      expect(await svc.deleteCoralPhoto(actorOf(owner), { imageId: img!.id })).toEqual({ ok: true });
      expect(await db.productImage.count({ where: { specimen: { code: r.code } } })).toBe(1);
      expect(await svc.discardDraft(actorOf(owner), { code: r.code })).toEqual({ ok: true });
      expect(await db.specimen.findUnique({ where: { code: r.code } })).toBeNull();
      expect(down).toHaveBeenCalledTimes(2);
      const logged = errors.mock.calls.map((c) => c.join(" ")).join("\n");
      expect(logged).toMatch(/\[media\] couldn't delete uploads\/\S+: Error: Photo storage DELETE failed/);
    } finally {
      down.mockRestore();
      errors.mockRestore();
    }
  });

  test("a draft that was published before can't be discarded", async () => {
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "unpublish" }));
    expect(await svc.discardDraft(actorOf(staff), { code: "CF-SPS-0142" })).toEqual({
      ok: false,
      error: "Only drafts that were never published can be discarded.",
    });
  });

  test("duplicate makes a new draft of the same species with a new ID", async () => {
    const r = ok(await svc.duplicateCoral(actorOf(staff), { code: "CF-SPS-0142", uploadIds: [], priceCents: 9500 }));
    expect(r.code).toBe("CF-SPS-0147");
    const [a, b] = [await coral("CF-SPS-0142"), await coral(r.code)];
    expect([b.productId, b.status, b.priceCents]).toEqual([a.productId, "DRAFT", 9500]);
  });

  test("a coral has at most 8 photos", async () => {
    const ids = [];
    for (let i = 0; i < 8; i++) ids.push(await upload(staff));
    ok(await svc.addCoralPhotos(actorOf(staff), { code: "CF-SPS-0142", uploadIds: ids }));
    expect(await svc.addCoralPhotos(actorOf(staff), { code: "CF-SPS-0142", uploadIds: [await upload(staff)] })).toEqual({
      ok: false,
      error: "A coral can have at most 8 photos.",
    });
  });

  test("reorder makes the first photo the main one; the last photo of a live coral can't be deleted", async () => {
    const [a, b] = [await upload(staff), await upload(staff)];
    ok(await svc.addCoralPhotos(actorOf(staff), { code: "CF-SPS-0142", uploadIds: [a, b] }));
    const imgs = await db.productImage.findMany({ where: { specimen: { code: "CF-SPS-0142" } }, orderBy: { sortOrder: "asc" } });
    ok(await svc.reorderCoralPhotos(actorOf(staff), { code: "CF-SPS-0142", imageIds: [imgs[1]!.id, imgs[0]!.id] }));
    expect((await db.productImage.findUniqueOrThrow({ where: { id: imgs[1]!.id } })).isPrimary).toBe(true);
    ok(await svc.setPhotoAltText(actorOf(staff), { imageId: imgs[1]!.id, altText: "Top view under blue light" }));
    ok(await svc.deleteCoralPhoto(actorOf(staff), { imageId: imgs[0]!.id }));
    expect(await svc.deleteCoralPhoto(actorOf(staff), { imageId: imgs[1]!.id })).toEqual({ ok: false, error: "A coral on sale needs at least one photo." });
  });
});

describe("photo races", () => {
  test("two deletes of the last two photos of a live coral leave one photo", async () => {
    const [a, b] = [await upload(staff), await upload(staff)];
    ok(await svc.addCoralPhotos(actorOf(staff), { code: "CF-SPS-0142", uploadIds: [a, b] }));
    const imgs = await db.productImage.findMany({ where: { specimen: { code: "CF-SPS-0142" } } });
    expect(imgs).toHaveLength(2);
    const results = await Promise.all(imgs.map((i) => svc.deleteCoralPhoto(actorOf(staff), { imageId: i.id })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const left = await db.productImage.findMany({ where: { specimen: { code: "CF-SPS-0142" } } });
    expect(left).toHaveLength(1);
    expect(left[0]!.isPrimary).toBe(true);
  });

  test("adding photos twice at once never passes 8, and exactly one photo is main", async () => {
    const mk = async (n: number) => {
      const ids = [];
      for (let i = 0; i < n; i++) ids.push(await upload(staff));
      return ids;
    };
    const [x, y] = [await mk(5), await mk(5)];
    const results = await Promise.all([x, y].map((ids) => svc.addCoralPhotos(actorOf(staff), { code: "CF-SPS-0142", uploadIds: ids })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const imgs = await db.productImage.findMany({ where: { specimen: { code: "CF-SPS-0142" } }, orderBy: { sortOrder: "asc" } });
    expect(imgs.length).toBeLessThanOrEqual(8);
    expect(imgs.filter((i) => i.isPrimary)).toHaveLength(1);
    expect(imgs.map((i) => i.sortOrder)).toEqual(imgs.map((_, i) => i));
  });

  test("saving without changes writes no history", async () => {
    const c = await coral("CF-SPS-0142");
    const before = await db.auditLog.count();
    expect(
      await svc.updateCoral(actorOf(owner), { code: c.code, priceCents: c.priceCents, sizeNote: c.sizeNote ?? "", notes: c.specimenNotes ?? "" }),
    ).toMatchObject({ ok: true });
    expect(await db.auditLog.count()).toBe(before);
  });
});

describe("upload purge", () => {
  test("a purge racing an attach never leaves an attached photo without files", async () => {
    const id = await upload(staff);
    await db.pendingUpload.update({ where: { id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    // The attach happens at the worst moment: while the purge is deleting files.
    const original = LocalStorage.prototype.delete;
    let raced = false;
    const spy = vi.spyOn(LocalStorage.prototype, "delete").mockImplementation(async function (this: InstanceType<typeof LocalStorage>, prefix: string) {
      if (!raced) {
        raced = true;
        await svc.addCoralPhotos(actorOf(staff), { code: "CF-SPS-0142", uploadIds: [id] });
      }
      return original.call(this, prefix);
    });
    try {
      await purgeStaleUploads();
    } finally {
      spy.mockRestore();
    }
    for (const img of await db.productImage.findMany({ where: { specimen: { code: "CF-SPS-0142" } } })) {
      expect(await mediaStorage().get(`${img.r2KeyBase}/400.jpg`)).not.toBeNull();
    }
    const left = await db.pendingUpload.findUnique({ where: { id } });
    expect(left).toBeNull();
  });
});

describe("reading", () => {
  test("the board lists corals by status with species, price and days listed", async () => {
    const r = ok(await svc.listCorals(actorOf(staff), { status: ["RESERVED"] }));
    expect(r.corals.map((c) => [c.code, c.reservedBy]).sort()).toEqual([
      ["CF-LPS-0084", "CF-10044"],
      ["CF-SPS-0139", "CF-10043"],
    ]);
    const all = ok(await svc.listCorals(actorOf(staff), { q: "0142" }));
    expect(all.corals[0]).toMatchObject({ code: "CF-SPS-0142", species: "Fox Flame Acropora", priceCents: 8500, status: "AVAILABLE" });
    expect(typeof all.corals[0]!.daysListed).toBe("number");
    expect(ok(await svc.listCorals(actorOf(staff), {})).counts).toMatchObject({ AVAILABLE: 22, RESERVED: 2, SOLD: 3 });
  });

  test("the detail shows photos and history, newest first, with who did it", async () => {
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markUnavailable", reason: "HOLD" }));
    ok(await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "makeAvailable" }));
    const r = ok(await svc.getCoral(actorOf(staff), "CF-SPS-0142"));
    expect(r.coral.history.slice(0, 2).map((h) => [h.label, h.by])).toEqual([
      ["Made available", "staff"],
      ["Marked unavailable: Hold", "staff"],
    ]);
  });
});
