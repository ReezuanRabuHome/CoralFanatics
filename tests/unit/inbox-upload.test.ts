import { describe, expect, test } from "vitest";
import { filesFromDataTransfer, isPhotoFile, sha256Hex, uploadOne, warnBeforeLeaving } from "@/components/admin/inbox/upload-queue";
import { ALREADY_IN_INBOX, SERVER_BUSY, SLOT_EXPIRED } from "@/modules/media/inbox-rules";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A fetch that answers from a list, recording each call. */
function fakeFetch(answers: (() => Response)[]) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected call to ${url}`);
    return next();
  }) as unknown as typeof fetch;
  return { f, calls };
}

const file = { name: "IMG_0001.jpg", type: "image/jpeg", size: 3, body: new Blob(["abc"]) };
const slot = () => json({ ok: true, uploadId: "u1", uploadUrl: "/api/uploads/tok" });

describe("uploadOne", () => {
  test("a busy server (503) is waited for and the same address tried again", async () => {
    const { f, calls } = fakeFetch([
      slot,
      () => json({ ok: false, error: "busy" }, 503, { "retry-after": "5" }),
      () => json({ ok: false, error: "busy" }, 503),
      () => json({ ok: true, uploadId: "u1", warning: "Smaller than recommended for zoom (2400 px)." }),
    ]);
    const waits: number[] = [];
    const r = await uploadOne(file, { batchId: "b1", sha256: "f".repeat(64) }, { fetch: f, wait: async (ms) => void waits.push(ms) });
    expect(r).toEqual({ state: "ready", warning: "Smaller than recommended for zoom (2400 px)." });
    expect(waits).toEqual([5000, 5000]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/uploads", "PUT /api/uploads/tok", "PUT /api/uploads/tok", "PUT /api/uploads/tok"]);
    expect(calls[0]!.body).toEqual({ contentType: "image/jpeg", size: 3, inbox: { batchId: "b1", fileName: "IMG_0001.jpg", sha256: "f".repeat(64) } });
  });

  test("a busy refusal after the bytes were read (the address is then gone) starts again with a new address, by itself", async () => {
    const { f, calls } = fakeFetch([slot, () => json({ ok: false, error: SERVER_BUSY }, 400), slot, () => json({ ok: true, uploadId: "u1" })]);
    const waits: number[] = [];
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async (ms) => void waits.push(ms) })).toEqual({ state: "ready" });
    expect(waits).toEqual([5000]);
    expect(calls.map((c) => c.method)).toEqual(["POST", "PUT", "POST", "PUT"]);
  });

  test("the file's place in its upload is sent, so the inbox keeps the browser's order", async () => {
    const { f, calls } = fakeFetch([slot, () => json({ ok: true, uploadId: "u1" })]);
    await uploadOne(file, { batchId: "b1", seq: 7 }, { fetch: f, wait: async () => {} });
    expect((calls[0]!.body as { inbox: { seq: number } }).inbox.seq).toBe(7);
  });

  test("an address that ran out while waiting is replaced, and the file carries on (review M1)", async () => {
    const { f, calls } = fakeFetch([slot, () => json({ ok: false, error: SLOT_EXPIRED }, 400), slot, () => json({ ok: true, uploadId: "u1" })]);
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async () => {} })).toEqual({ state: "ready" });
    expect(calls.map((c) => c.method)).toEqual(["POST", "PUT", "POST", "PUT"]);
  });

  test("busy waiting stops well inside the address's 10 minutes (review M1)", async () => {
    const answers = [slot, ...Array.from({ length: 200 }, () => () => json({ ok: false, error: "busy" }, 503))];
    const { f } = fakeFetch(answers);
    let waited = 0;
    const r = await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async (ms) => void (waited += ms) });
    expect(r.state).toBe("error");
    expect(waited).toBeLessThanOrEqual(8 * 60_000);
  });

  test("a PUT cut off by the network (how some browsers report an early 503) is tried again a few times (review M2)", async () => {
    let puts = 0;
    const f = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return slot();
      if (++puts < 3) throw new TypeError("Failed to fetch");
      return json({ ok: true, uploadId: "u1" });
    }) as unknown as typeof fetch;
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async () => {} })).toEqual({ state: "ready" });
    expect(puts).toBe(3);
  });

  test("a PUT that keeps failing on the network gives up with a retry button", async () => {
    let puts = 0;
    const f = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return slot();
      puts++;
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async () => {} })).toEqual({
      state: "error",
      error: "The upload didn't finish. Check the connection and try again.",
    });
    expect(puts).toBeLessThanOrEqual(6);
  });

  test("leaving the page stops a file waiting on a busy server: no more requests (review I2)", async () => {
    const stop = new AbortController();
    const { f, calls } = fakeFetch([slot, () => json({ ok: false, error: "busy" }, 503), () => json({ ok: true, uploadId: "u1" })]);
    const r = await uploadOne(file, { batchId: "b1", signal: stop.signal }, { fetch: f, wait: async () => stop.abort() });
    expect(r).toEqual({ state: "stopped" });
    expect(calls).toHaveLength(2);
  });

  test("a file not yet started when the page is left is never sent (review I2)", async () => {
    const stop = new AbortController();
    stop.abort();
    const { f, calls } = fakeFetch([]);
    expect(await uploadOne(file, { batchId: "b1", signal: stop.signal }, { fetch: f, wait: async () => {} })).toEqual({ state: "stopped" });
    expect(calls).toHaveLength(0);
  });

  test("a file already in the inbox is skipped without sending it", async () => {
    const { f, calls } = fakeFetch([() => json({ ok: false, error: ALREADY_IN_INBOX }, 400)]);
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async () => {} })).toEqual({ state: "duplicate" });
    expect(calls).toHaveLength(1);
  });

  test("the server finding a duplicate on arrival is also a skip", async () => {
    const { f } = fakeFetch([slot, () => json({ ok: false, error: ALREADY_IN_INBOX }, 400)]);
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async () => {} })).toEqual({ state: "duplicate" });
  });

  test("a refused photo reports the server's words", async () => {
    const { f } = fakeFetch([slot, () => json({ ok: false, error: "This photo is too small (under 1000 px)." }, 400)]);
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async () => {} })).toEqual({
      state: "error",
      error: "This photo is too small (under 1000 px).",
    });
  });

  test("a dropped connection is an error that can be retried, not a crash", async () => {
    const f = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await uploadOne(file, { batchId: "b1" }, { fetch: f, wait: async () => {} })).toEqual({
      state: "error",
      error: "The upload didn't finish. Check the connection and try again.",
    });
  });
});

describe("leaving the page", () => {
  test("the browser's leave warning is asked for both ways (review M5)", () => {
    const e = {
      prevented: false,
      returnValue: undefined as unknown,
      preventDefault() {
        this.prevented = true;
      },
    };
    warnBeforeLeaving(e as unknown as BeforeUnloadEvent);
    expect(e.prevented).toBe(true);
    expect(e.returnValue).toBe("");
  });
});

describe("picking files", () => {
  test("JPEG, PNG and WebP by type or by name; anything else is not a photo", () => {
    expect(isPhotoFile("a.JPG", "")).toBe(true);
    expect(isPhotoFile("a.webp", "")).toBe(true);
    expect(isPhotoFile("scan", "image/png")).toBe(true);
    expect(isPhotoFile("IMG_1.HEIC", "image/heic")).toBe(false);
    expect(isPhotoFile(".DS_Store", "")).toBe(false);
  });

  test("a dropped folder is walked, including folders inside it, reading entries until none are left", async () => {
    const f = (name: string) => ({ isFile: true, isDirectory: false, name, file: (ok: (x: File) => void) => ok(new File(["x"], name)) });
    const dir = (name: string, children: unknown[]) => {
      // Browsers hand back a folder's entries in batches; an empty batch means the end.
      const batches = [children.slice(0, 1), children.slice(1), []];
      return { isFile: false, isDirectory: true, name, createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => ok(batches.shift() ?? []) }) };
    };
    const tree = dir("corals", [f("a.jpg"), f("b.png"), dir("more", [f("c.webp"), f("notes.txt")])]);
    const dt = { items: [{ kind: "file", webkitGetAsEntry: () => tree }], files: [] } as unknown as DataTransfer;
    expect((await filesFromDataTransfer(dt)).map((x) => x.name).sort()).toEqual(["a.jpg", "b.png", "c.webp", "notes.txt"]);
  });

  test("without folder support the dropped files are used as they are", async () => {
    const dt = { items: [], files: [new File(["x"], "a.jpg")] } as unknown as DataTransfer;
    expect((await filesFromDataTransfer(dt)).map((x) => x.name)).toEqual(["a.jpg"]);
  });

  test("sha256Hex hashes the bytes", async () => {
    expect(await sha256Hex(new Blob(["abc"]))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
