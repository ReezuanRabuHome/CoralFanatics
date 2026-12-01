import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const MEDIA = mkdtempSync(join(tmpdir(), "cf-media-"));
process.env.MEDIA_DIR = MEDIA;

const { processPhoto } = await import("@/modules/media/process");
const { mediaStorage } = await import("@/modules/media/storage");
const { createUploadSlot, receiveUpload, takeReadyUploads, purgeStaleUploads } = await import("@/modules/media/uploads");
const { GET: mediaGET } = await import("@/app/api/media/[...key]/route");
const { POST: slotPOST } = await import("@/app/api/uploads/route");
const { PUT: uploadPUT } = await import("@/app/api/uploads/[token]/route");
const { actorOf, createUser, db, headersFor, resetData, signIn } = await import("./helpers");

/** A request body sent in chunks with no Content-Length (as a client may), counting what was read. */
function chunked(total: number, chunkSize = 64 * 1024) {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= total) return c.close();
      const n = Math.min(chunkSize, total - sent);
      sent += n;
      c.enqueue(new Uint8Array(n));
    },
  });
  return { stream, read: () => sent };
}

const SITE = "http://localhost:3000";
const LIME = readFileSync("public/photos/acropora-lime.jpg"); // 2000 × 1708, a real shop photo

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A tiny file whose header claims 20000 × 20000 pixels. */
function hugePngHeader(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(20000, 0);
  ihdr.writeUInt32BE(20000, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.alloc(10))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const means = async (buf: Buffer) => (await sharp(buf).stats()).channels.slice(0, 3).map((c) => c.mean);

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;

beforeAll(() => undefined);
beforeEach(async () => {
  await resetData();
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(async () => {
  rmSync(MEDIA, { recursive: true, force: true });
  await db.$disconnect();
});

describe("processPhoto", () => {
  test("makes the widths up to the original, in WebP and JPEG, with a size warning", async () => {
    const p = await processPhoto(LIME, "test/lime");
    expect([p.width, p.height]).toEqual([2000, 1708]);
    expect(p.files.filter((f) => f.format === "jpeg").map((f) => f.width)).toEqual([1600, 1000, 600, 400]);
    expect(p.files.filter((f) => f.format === "webp").map((f) => f.width)).toEqual([1600, 1000, 600, 400]);
    expect(p.warning).toBe("Smaller than recommended for zoom (2400 px).");
    expect(p.dominantColour).toMatch(/^#[0-9a-f]{6}$/);
    expect(p.blurDataUrl).toMatch(/^data:image\/webp;base64,/);
  });

  test("colours are not changed: the 400 px copy matches a plain resize of the original", async () => {
    await processPhoto(LIME, "test/lime");
    const ours = (await mediaStorage().get("test/lime/400.jpg"))!.data;
    const plain = await sharp(LIME).rotate().resize({ width: 400 }).jpeg({ quality: 85 }).toBuffer();
    const [a, b] = [await means(ours), await means(plain)];
    a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(6));
  });

  test("no stored file keeps EXIF or GPS", async () => {
    const withGps = await sharp(LIME)
      .withExif({ IFD0: { Copyright: "shop" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "1/1 17/1 0/1" } })
      .jpeg()
      .toBuffer();
    expect((await sharp(withGps).metadata()).exif).toBeDefined();
    const p = await processPhoto(withGps, "test/gps");
    for (const f of [...p.files.map((x) => x.key), "test/gps/full.jpg"]) {
      const stored = (await mediaStorage().get(f))!.data;
      expect((await sharp(stored).metadata()).exif, f).toBeUndefined();
    }
  });

  test("a portrait phone photo (EXIF orientation 6) is stored upright", async () => {
    const raw = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#204080" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const p = await processPhoto(raw, "test/portrait");
    expect([p.width, p.height]).toEqual([1200, 1600]);
    const full = (await mediaStorage().get("test/portrait/full.jpg"))!.data;
    const m = await sharp(full).metadata();
    expect([m.width, m.height]).toEqual([1200, 1600]);
  });

  test("a file that decodes to a huge image is refused before processing", async () => {
    await expect(processPhoto(hugePngHeader(), "test/huge")).rejects.toThrow("This photo is too large to process.");
  });

  test("a photo under 1000 px on its long edge is refused", async () => {
    const small = await sharp({ create: { width: 900, height: 700, channels: 3, background: "#000" } })
      .jpeg()
      .toBuffer();
    await expect(processPhoto(small, "test/small")).rejects.toThrow("This photo is too small (under 1000 px).");
  });

  test("photos are processed one at a time, whoever asks (security review L5)", async () => {
    // A storage that records which photo each write belongs to: one photo's writes never interleave with another's.
    const writes: string[] = [];
    const storage = {
      put: async (key: string) => void writes.push(key.split("/")[1]!),
      get: async () => null,
      delete: async () => {},
    };
    await Promise.all(["a", "b", "c"].map((n) => processPhoto(LIME, `test/${n}`, storage)));
    const runs = writes.filter((w, i) => w !== writes[i - 1]);
    expect(runs).toHaveLength(3);
    expect(new Set(runs).size).toBe(3);
  });

  test('photo storage failing gets its own message, not "try another file" (R2 review minor 4)', async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = {
      put: async () => {
        throw new Error("Photo storage PUT test/down/full.jpg failed with status 503");
      },
      get: async () => null,
      delete: async () => {
        throw new Error("Photo storage DELETE failed: R2 could not be reached");
      },
    };
    await expect(processPhoto(LIME, "test/down", down)).rejects.toThrow("The photo couldn't be saved just now. Try again in a few minutes.");
    const logged = errors.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("test/down");
    errors.mockRestore();
  });

  test("a non-image is refused", async () => {
    await expect(processPhoto(Buffer.from("not a photo at all"), "test/text")).rejects.toThrow("This file isn't a photo.");
  });
});

describe("photo colour and transparency", () => {
  test("a Display P3 photo keeps its colour in sRGB", async () => {
    const [r, g, b] = [200, 120, 90];
    // A JPEG whose stored numbers are (200, 120, 90) and which is tagged Display P3 (sharp's own P3 profile
    // inserted as an APP2 segment, so no conversion happens while building it).
    const solid = () => sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r, g, b } } });
    const icc = (await sharp(await solid().withIccProfile("p3").jpeg().toBuffer()).metadata()).icc!;
    const plain = await solid().jpeg({ quality: 100, chromaSubsampling: "4:4:4" }).toBuffer();
    const segment = Buffer.concat([
      Buffer.from([0xff, 0xe2, (icc.length + 16) >> 8, (icc.length + 16) & 255]),
      Buffer.from("ICC_PROFILE\0\x01\x01", "latin1"),
      icc,
    ]);
    const at = plain[2] === 0xff && plain[3] === 0xe0 ? 4 + plain.readUInt16BE(4) : 2;
    const p3 = Buffer.concat([plain.subarray(0, at), segment, plain.subarray(at)]);
    // sharp reads it as Display P3: it carries the profile, and decoding already converts the numbers.
    expect((await sharp(p3).metadata()).hasProfile).toBe(true);
    const decoded = [...(await sharp(p3).raw().toBuffer()).subarray(0, 3)];
    expect(Math.abs(decoded[0]! - r)).toBeGreaterThan(8);
    await processPhoto(p3, "test/p3");
    const out = (await means((await mediaStorage().get("test/p3/400.jpg"))!.data)) as number[];
    // Display P3 → sRGB, worked out here: decode, 3×3 matrix on linear light, encode.
    const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const enc = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
    const [lr, lg, lb] = [r, g, b].map(lin) as [number, number, number];
    const expected = [1.2249401 * lr - 0.2249404 * lg, -0.0420569 * lr + 1.0420571 * lg, -0.0196376 * lr - 0.0786361 * lg + 1.0982735 * lb].map(enc);
    out.forEach((v, i) => expect(Math.abs(v - expected[i]!)).toBeLessThan(3));
  });

  test("a transparent PNG gets the shop background in JPEG and keeps transparency in WebP", async () => {
    const png = await sharp({ create: { width: 1200, height: 1200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([
        {
          input: await sharp({ create: { width: 600, height: 1200, channels: 3, background: "#cc3322" } })
            .png()
            .toBuffer(),
          left: 0,
          top: 0,
        },
      ])
      .png()
      .toBuffer();
    await processPhoto(png, "test/alpha");
    for (const f of ["400.jpg", "full.jpg"]) {
      const jpg = (await mediaStorage().get(`test/alpha/${f}`))!.data;
      const { data, info } = await sharp(jpg).raw().toBuffer({ resolveWithObject: true });
      expect(info.channels).toBe(3);
      const at = (x: number, y: number) => [0, 1, 2].map((c) => data[(y * info.width + x) * info.channels + c]!);
      const [r, g, b] = at(info.width - 10, 10);
      expect([Math.abs(r! - 10), Math.abs(g! - 23), Math.abs(b! - 51)].every((d) => d <= 3)).toBe(true);
      expect(at(10, 10)[0]).toBeGreaterThan(150); // the opaque red part is untouched
    }
    const webp = await sharp((await mediaStorage().get("test/alpha/400.webp"))!.data).metadata();
    expect(webp.hasAlpha).toBe(true);
    const alpha = await sharp((await mediaStorage().get("test/alpha/400.webp"))!.data)
      .extractChannel(3)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(alpha.data[10 * alpha.info.width + alpha.info.width - 10]).toBe(0);
  });
});

describe("upload slots", () => {
  const slot = (u: U, size = LIME.length, contentType = "image/jpeg") => createUploadSlot(actorOf(u), { contentType, size });
  const tokenOf = (url: string) => url.split("/").pop()!;

  test("a slot then an upload gives a READY photo in the user's holding area", async () => {
    const s = await slot(staff);
    if (!s.ok) throw new Error(s.error);
    expect(s.uploadUrl).toMatch(/^\/api\/uploads\/[A-Za-z0-9_-]{43}$/);
    const r = await receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), LIME, "image/jpeg");
    expect(r).toMatchObject({ ok: true, uploadId: s.uploadId, width: 2000, height: 1708, warning: "Smaller than recommended for zoom (2400 px)." });
    expect(await db.pendingUpload.findUniqueOrThrow({ where: { id: s.uploadId } })).toMatchObject({ status: "READY", userId: staff.id });
  });

  test("only allowed types and sizes get a slot", async () => {
    expect(await slot(staff, 1000, "image/gif")).toEqual({ ok: false, error: "Use a JPEG, PNG or WebP photo." });
    expect(await slot(staff, 26 * 1024 * 1024)).toEqual({ ok: false, error: "Photos can be up to 25 MB." });
  });

  test("a disabled user gets no slot", async () => {
    expect((await createUploadSlot(actorOf(staff, { status: "DISABLED" }), { contentType: "image/jpeg", size: 100 })).ok).toBe(false);
  });

  test("the upload must match the slot", async () => {
    const s = await slot(staff, 1000);
    if (!s.ok) throw new Error(s.error);
    expect(await receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), LIME, "image/jpeg")).toEqual({ ok: false, error: "The file is bigger than expected." });
    const s2 = await slot(staff);
    if (!s2.ok) throw new Error(s2.error);
    expect(await receiveUpload(actorOf(staff), tokenOf(s2.uploadUrl), LIME, "image/png")).toEqual({ ok: false, error: "The file type doesn't match." });
  });

  test("an expired address is refused", async () => {
    const s = await slot(staff);
    if (!s.ok) throw new Error(s.error);
    await db.pendingUpload.update({ where: { id: s.uploadId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), LIME, "image/jpeg")).toEqual({ ok: false, error: "This upload address has expired." });
  });

  test("another user's address is refused", async () => {
    const s = await slot(staff);
    if (!s.ok) throw new Error(s.error);
    expect(await receiveUpload(actorOf(owner), tokenOf(s.uploadUrl), LIME, "image/jpeg")).toEqual({ ok: false, error: "This upload address isn't yours." });
  });

  test("the same address used twice gives one photo; the second upload is refused", async () => {
    const s = await slot(staff);
    if (!s.ok) throw new Error(s.error);
    const [a, b] = await Promise.all([
      receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), LIME, "image/jpeg"),
      receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), LIME, "image/jpeg"),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await db.pendingUpload.count({ where: { status: "READY" } })).toBe(1);
  });

  test("a failed photo leaves nothing behind", async () => {
    const s = await slot(staff, 100, "image/jpeg");
    if (!s.ok) throw new Error(s.error);
    expect(await receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), Buffer.from("not a photo"), "image/jpeg")).toEqual({
      ok: false,
      error: "This file isn't a photo.",
    });
    expect(await db.pendingUpload.count()).toBe(0);
  });

  test("a user can have at most 40 photos waiting", async () => {
    for (let i = 0; i < 40; i++) {
      const s = await slot(staff);
      if (!s.ok) throw new Error(`slot ${i}: ${s.error}`);
    }
    const message = "You have 40 photos waiting. Add them to a coral or product, or wait a day before uploading more.";
    expect(await slot(staff)).toEqual({ ok: false, error: message });
    // Another user is not affected.
    expect((await slot(owner)).ok).toBe(true);
    // A photo that gets attached no longer counts.
    const one = (await db.pendingUpload.findFirstOrThrow({ where: { userId: staff.id } })).id;
    await db.pendingUpload.update({ where: { id: one }, data: { status: "ATTACHED" } });
    expect((await slot(staff)).ok).toBe(true);
  });

  test("expired upload slots don't count toward the cap", async () => {
    for (let i = 0; i < 40; i++) {
      const s = await slot(staff);
      if (!s.ok) throw new Error(`slot ${i}: ${s.error}`);
    }
    expect((await slot(staff)).ok).toBe(false);
    // Ten slots run out without ever being used: they were never photos.
    const some = await db.pendingUpload.findMany({ where: { userId: staff.id, status: "WAITING" }, take: 10 });
    await db.pendingUpload.updateMany({ where: { id: { in: some.map((r) => r.id) } }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect((await slot(staff)).ok).toBe(true);
  });

  test("takeReadyUploads only takes the user's own READY uploads and marks them attached", async () => {
    const s = await slot(staff);
    if (!s.ok) throw new Error(s.error);
    await receiveUpload(actorOf(staff), tokenOf(s.uploadUrl), LIME, "image/jpeg");
    await expect(db.$transaction((tx) => takeReadyUploads(tx, owner.id, [s.uploadId]))).rejects.toThrow(
      "Some photos are no longer available. Upload them again.",
    );
    const taken = await db.$transaction((tx) => takeReadyUploads(tx, staff.id, [s.uploadId]));
    expect(taken.map((t) => t.id)).toEqual([s.uploadId]);
    expect((await db.pendingUpload.findUniqueOrThrow({ where: { id: s.uploadId } })).status).toBe("ATTACHED");
  });

  test("uploads left unattached for 24 hours are deleted with their files", async () => {
    const old = await slot(staff);
    const fresh = await slot(staff);
    if (!old.ok || !fresh.ok) throw new Error("slot");
    await receiveUpload(actorOf(staff), tokenOf(old.uploadUrl), LIME, "image/jpeg");
    const keyBase = (await db.pendingUpload.findUniqueOrThrow({ where: { id: old.uploadId } })).keyBase!;
    await db.pendingUpload.update({ where: { id: old.uploadId }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    expect(await purgeStaleUploads()).toBe(1);
    expect(await db.pendingUpload.findUnique({ where: { id: old.uploadId } })).toBeNull();
    expect(await mediaStorage().get(`${keyBase}/400.jpg`)).toBeNull();
    expect(await db.pendingUpload.findUnique({ where: { id: fresh.uploadId } })).not.toBeNull();
  });

  test("the purge carries on past a file that photo storage can't delete (R2 review minor 4)", async () => {
    const [a, b] = [await slot(staff), await slot(staff)];
    if (!a.ok || !b.ok) throw new Error("slot");
    await receiveUpload(actorOf(staff), tokenOf(a.uploadUrl), LIME, "image/jpeg");
    await receiveUpload(actorOf(staff), tokenOf(b.uploadUrl), LIME, "image/jpeg");
    await db.pendingUpload.updateMany({ data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    const { LocalStorage } = await import("@/modules/media/local-storage");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = LocalStorage.prototype.delete;
    const keyA = `uploads/${a.uploadId}`;
    const flaky = vi.spyOn(LocalStorage.prototype, "delete").mockImplementation(async function (this: InstanceType<typeof LocalStorage>, prefix: string) {
      if (prefix === keyA) throw new Error("Photo storage DELETE failed with status 503");
      return real.call(this, prefix);
    });
    try {
      expect(await purgeStaleUploads()).toBe(2);
      expect(await db.pendingUpload.count()).toBe(0);
      expect(await mediaStorage().get(`uploads/${b.uploadId}/400.jpg`)).toBeNull();
      expect(errors.mock.calls.map((c) => c.join(" ")).join("\n")).toContain(`[media] couldn't delete ${keyA}`);
    } finally {
      flaky.mockRestore();
      errors.mockRestore();
    }
  });
});

describe("upload routes", () => {
  const put = (token: string, body: BodyInit, cookie: string) =>
    uploadPUT(
      new Request(`http://localhost:3000/api/uploads/${token}`, {
        method: "PUT",
        body,
        headers: { ...Object.fromEntries(headersFor(cookie)), "content-type": "image/jpeg", origin: SITE },
        duplex: "half",
      } as RequestInit),
      {
        params: Promise.resolve({ token }),
      },
    );
  const newSlot = async (cookie: string, size: number) => {
    const res = await slotPOST(
      new Request("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { ...Object.fromEntries(headersFor(cookie)), origin: SITE },
        body: JSON.stringify({ contentType: "image/jpeg", size }),
      }),
    );
    return (await res.json()) as { ok: boolean; uploadId: string; uploadUrl: string };
  };

  test("a body larger than the slot is cut off while it arrives, even without a Content-Length", async () => {
    const { cookie } = await signIn("staff@example.test");
    const s = await newSlot(cookie, 1000);
    const body = chunked(30 * 1024 * 1024);
    const res = await put(s.uploadUrl.split("/").pop()!, body.stream, cookie);
    expect(res.status).toBe(413);
    expect(body.read()).toBeLessThan(2 * 1024 * 1024);
    expect((await db.pendingUpload.findUniqueOrThrow({ where: { id: s.uploadId } })).status).toBe("WAITING");
  });

  test("an invalid address is refused before the body is read", async () => {
    const { cookie } = await signIn("staff@example.test");
    const body = chunked(10 * 1024 * 1024);
    const res = await put("not-a-real-token-not-a-real-token-not-a-real", body.stream, cookie);
    expect(res.status).toBe(400);
    expect(body.read()).toBeLessThan(1024 * 1024);
  });

  test("a whole photo streamed to the route is processed", async () => {
    const { cookie } = await signIn("staff@example.test");
    const s = await newSlot(cookie, LIME.length);
    const res = await put(s.uploadUrl.split("/").pop()!, new Blob([new Uint8Array(LIME)]), cookie);
    expect(await res.json()).toMatchObject({ ok: true, uploadId: s.uploadId, width: 2000 });
  });

  test("uploads from another site are refused", async () => {
    const { cookie } = await signIn("staff@example.test");
    const refused = { ok: false, error: "Refresh the page and try again." };
    const post = (origin?: string) =>
      slotPOST(
        new Request("http://localhost:3000/api/uploads", {
          method: "POST",
          headers: { ...Object.fromEntries(headersFor(cookie)), ...(origin ? { origin } : {}) },
          body: JSON.stringify({ contentType: "image/jpeg", size: 1000 }),
        }),
      );
    for (const origin of ["https://evil.example", "http://localhost:3000.evil.example", undefined]) {
      const res = await post(origin);
      expect([res.status, await res.json()]).toEqual([403, refused]);
    }
    expect(await db.pendingUpload.count()).toBe(0);
    const s = await newSlot(cookie, 1000);
    const bad = await uploadPUT(
      new Request(`http://localhost:3000/api/uploads/${s.uploadUrl.split("/").pop()}`, {
        method: "PUT",
        body: new Blob([new Uint8Array(10)]),
        headers: { ...Object.fromEntries(headersFor(cookie)), "content-type": "image/jpeg", origin: "https://evil.example" },
      }),
      { params: Promise.resolve({ token: s.uploadUrl.split("/").pop()! }) },
    );
    expect([bad.status, await bad.json()]).toEqual([403, refused]);
    expect((await db.pendingUpload.findUniqueOrThrow({ where: { id: s.uploadId } })).status).toBe("WAITING");
  });

  test("an Owner who hasn't set up two-factor can't use the upload or photo routes", async () => {
    const { cookie } = await signIn("owner@example.test");
    const res = await slotPOST(
      new Request("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { ...Object.fromEntries(headersFor(cookie)), origin: SITE },
        body: JSON.stringify({ contentType: "image/jpeg", size: 100 }),
      }),
    );
    expect(res.status).toBe(401);
    await processPhoto(LIME, "test/gate");
    const photo = await mediaGET(new Request("http://localhost:3000/api/media/test/gate/400.webp", { headers: headersFor(cookie) }), {
      params: Promise.resolve({ key: ["test", "gate", "400.webp"] }),
    });
    expect(photo.status).toBe(404);
  });
});

describe("serving photos", () => {
  test("signed-out requests get 404; a signed-in admin gets the photo, privately cached", async () => {
    await processPhoto(LIME, "test/serve");
    const get = (headers: Headers) =>
      mediaGET(new Request("http://localhost:3000/api/media/test/serve/400.webp", { headers }), {
        params: Promise.resolve({ key: ["test", "serve", "400.webp"] }),
      });
    expect((await get(new Headers())).status).toBe(404);
    const { cookie } = await signIn("staff@example.test");
    const res = await get(headersFor(cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
  });

  test("keys can't escape the media folder", async () => {
    const { cookie } = await signIn("staff@example.test");
    const res = await mediaGET(new Request("http://localhost:3000/api/media/x", { headers: headersFor(cookie) }), {
      params: Promise.resolve({ key: ["..", "..", ".env"] }),
    });
    expect(res.status).toBe(404);
  });
});
