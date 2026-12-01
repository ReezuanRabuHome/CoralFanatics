import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { R2Storage } from "@/modules/media/r2-storage";
import { startFakeS3, type FakeS3 } from "../fakes/s3-server";

/**
 * The R2 driver against an in-process fake S3 (tests/fakes/s3-server.ts) on a random local port, which
 * checks every signature and refuses a wrong one with 403. No database and no Cloudflare: this file runs
 * with the unit tests (npm test), because the integration config migrates and needs DATABASE_URL_TEST.
 */

const keys = { accessKeyId: "fake-r2-access-key", secretAccessKey: "fake-r2-secret-0123456789abcdef" };
let fake: FakeS3;
let r2: R2Storage;
const make = (over: Partial<ConstructorParameters<typeof R2Storage>[0]> = {}) =>
  new R2Storage({ accountId: "abc123def456", bucket: "cf-photos", ...keys, endpoint: fake.endpoint, retries: 0, ...over });

beforeAll(async () => {
  fake = await startFakeS3({ bucket: "cf-photos", ...keys, pageSize: 2 });
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.objects.clear();
  fake.requests.length = 0;
  fake.failWith = null;
  r2 = make();
});

describe("R2 driver against the fake S3", () => {
  test("put, get and delete round-trip the exact bytes and content type", async () => {
    const photo = randomBytes(4096);
    await r2.put("corals/k7f2/400.webp", photo, "image/webp");
    const got = await r2.get("corals/k7f2/400.webp");
    expect(got).not.toBeNull();
    expect(got!.data.equals(photo)).toBe(true);
    expect(got!.contentType).toBe("image/webp");

    await r2.delete("corals/k7f2");
    expect(await r2.get("corals/k7f2/400.webp")).toBeNull();
  });

  test("get of a missing key is null", async () => {
    expect(await r2.get("corals/none/400.webp")).toBeNull();
    expect(fake.requests).toHaveLength(1);
  });

  test("delete removes every file under the photo's folder, across list pages, and nothing beside it", async () => {
    const files = ["full.jpg", "400.webp", "400.jpg", "600.webp", "600.jpg"].map((f) => `corals/k7f2/${f}`);
    for (const k of files) await r2.put(k, Buffer.from(k), "image/jpeg");
    // Same leading characters, different folder: must survive.
    await r2.put("corals/k7f20/400.webp", Buffer.from("other"), "image/webp");
    await r2.put("corals/k7f2.jpg", Buffer.from("other"), "image/jpeg");

    await r2.delete("corals/k7f2");
    expect([...fake.objects.keys()].sort()).toEqual(["corals/k7f2.jpg", "corals/k7f20/400.webp"]);
    // The fake lists two keys a page, so five files needed three list requests.
    expect(fake.requests.filter((r) => r.url.includes("list-type=2"))).toHaveLength(3);
  });

  test("delete of a folder that has no files is fine", async () => {
    await expect(r2.delete("corals/empty")).resolves.toBeUndefined();
  });

  test("a wrong secret is refused (403) and the error names the status, not the secret", async () => {
    const wrong = make({ secretAccessKey: "not-the-right-secret-at-all-000000" });
    const err = await wrong.put("corals/k7f2/400.webp", Buffer.from("x"), "image/webp").catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/403/);
    expect((err as Error).message).not.toContain("not-the-right-secret-at-all-000000");
    expect((err as Error).message).not.toContain(keys.secretAccessKey);
    expect((err as Error).message).not.toMatch(/X-Amz-|Signature=|Credential=/);
    expect(fake.objects.size).toBe(0);
    // A refused get is an error too, not a quiet "missing".
    await expect(wrong.get("corals/k7f2/400.webp")).rejects.toThrow(/403/);
  });

  test("a server error throws with its status (no silent null)", async () => {
    await r2.put("corals/k7f2/400.webp", Buffer.from("x"), "image/webp");
    fake.failWith = 500;
    await expect(r2.get("corals/k7f2/400.webp")).rejects.toThrow(/500/);
    await expect(r2.put("corals/k7f2/600.webp", Buffer.from("x"), "image/webp")).rejects.toThrow(/500/);
    await expect(r2.delete("corals/k7f2")).rejects.toThrow(/500/);
  });

  test("a server error is retried before it is reported", async () => {
    const retrying = make({ retries: 2 });
    await retrying.put("corals/k7f2/400.webp", Buffer.from("x"), "image/webp");
    fake.requests.length = 0;
    fake.failWith = 503;
    await expect(retrying.get("corals/k7f2/400.webp")).rejects.toThrow(/503/);
    expect(fake.requests).toHaveLength(3);
  });

  test("unsafe keys (spaces, unicode, .., a leading slash) make no request at all", async () => {
    for (const key of ["corals/k7f2/my photo.jpg", "corals/ünïcode/400.webp", "corals/../x.jpg", "/corals/k7f2/400.webp"]) {
      await expect(r2.put(key, Buffer.from("x"), "image/jpeg")).rejects.toThrow(/Unsafe media key/);
      expect(await r2.get(key)).toBeNull();
      await expect(r2.delete(key)).rejects.toThrow(/Unsafe media key/);
    }
    expect(fake.requests).toHaveLength(0);
  });
});

/** The R2 review's minors 1, 2, 3 and 6 (task-1-review.md). */
describe("R2 driver: failure paths", () => {
  /** A fetch that never answers until its signal fires, counting calls. */
  const hanging = () => {
    const calls: string[] = [];
    const fetchImpl = ((url: string, init: RequestInit) => {
      calls.push(String(url));
      return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };

  test("a request that times out is not retried (minor 1)", async () => {
    const h = hanging();
    const r = make({ fetch: h.fetchImpl, retries: 2, timeoutMs: 50 });
    const t0 = Date.now();
    await expect(r.get("corals/k7f2/400.webp")).rejects.toThrow(/GET corals\/k7f2\/400\.webp .*timed out/);
    expect(h.calls).toHaveLength(1);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  test("a get has one deadline for all its attempts, about 20 s by default (minor 1)", async () => {
    let calls = 0;
    // Every answer is a 503 after 40 ms: retries keep going until the deadline, never past it.
    const slow503 = (async (_url: string, init: RequestInit) => {
      calls++;
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 40);
        init.signal!.addEventListener("abort", () => (clearTimeout(t), reject(init.signal!.reason)));
      });
      return new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 });
    }) as unknown as typeof fetch;
    const r = make({ fetch: slow503, retries: 50, getDeadlineMs: 300 });
    const t0 = Date.now();
    await expect(r.get("corals/k7f2/400.webp")).rejects.toThrow(/corals\/k7f2\/400\.webp/);
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(calls).toBeLessThan(10);
    expect(new R2Storage({ accountId: "abc123def456", bucket: "cf-photos", ...keys }).deadlines.get).toBe(20_000);
  });

  test("a listing whose continuation token repeats stops with an error, never loops (minor 2)", async () => {
    let lists = 0;
    const looping = (async (url: string) => {
      if (String(url).includes("list-type=2")) {
        lists++;
        return new Response(
          `<ListBucketResult><Contents><Key>corals/k7f2/400.webp</Key></Contents><IsTruncated>true</IsTruncated><NextContinuationToken>same</NextContinuationToken></ListBucketResult>`,
          { status: 200 },
        );
      }
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await expect(make({ fetch: looping }).delete("corals/k7f2")).rejects.toThrow(/listing .* repeated/);
    expect(lists).toBe(2);
  });

  test("a listing stops after its page cap (minor 2)", async () => {
    let n = 0;
    const endless = (async (url: string) => {
      if (String(url).includes("list-type=2"))
        return new Response(`<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>t${n++}</NextContinuationToken></ListBucketResult>`, {
          status: 200,
        });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    await expect(make({ fetch: endless, maxListPages: 5 }).delete("corals/k7f2")).rejects.toThrow(/more than 5 pages/);
    expect(n).toBe(5);
  });

  test("a missing object is null, but a missing bucket is an error (minor 3)", async () => {
    expect(await r2.get("corals/none/400.webp")).toBeNull();
    const wrongBucket = make({ bucket: "cf-photos-typo" });
    await expect(wrongBucket.get("corals/k7f2/400.webp")).rejects.toThrow(/404 \(NoSuchBucket\)/);
    await expect(wrongBucket.delete("corals/k7f2")).rejects.toThrow(/NoSuchBucket/);
    // A bare 404 on an object (no error code) still reads as missing.
    const bare = make({ fetch: (async () => new Response(null, { status: 404 })) as unknown as typeof fetch });
    expect(await bare.get("corals/k7f2/400.webp")).toBeNull();
  });

  test("the keys can't be printed through inspect or JSON (minor 6)", () => {
    const shown = `${inspect(r2, { depth: 10, showHidden: true })} ${JSON.stringify(r2)} ${Object.values(r2).join(" ")}`;
    expect(shown).not.toContain(keys.secretAccessKey);
    expect(shown).not.toContain(keys.accessKeyId);
  });
});

describe("choosing the driver", () => {
  test("MEDIA_DRIVER=r2 makes mediaStorage() use R2 with the R2_* settings", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@localhost:5432/db");
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    vi.stubEnv("MEDIA_DRIVER", "r2");
    vi.stubEnv("R2_ACCOUNT_ID", "abc123def456");
    vi.stubEnv("R2_BUCKET", "cf-photos");
    vi.stubEnv("R2_ACCESS_KEY_ID", keys.accessKeyId);
    vi.stubEnv("R2_SECRET_ACCESS_KEY", keys.secretAccessKey);
    vi.stubEnv("R2_ENDPOINT", fake.endpoint);
    try {
      const { mediaStorage } = await import("@/modules/media/storage");
      const storage = mediaStorage();
      expect(storage).toBeInstanceOf(R2Storage);
      await storage.put("products/p1/400.jpg", Buffer.from("jpeg bytes"), "image/jpeg");
      expect(fake.objects.get("products/p1/400.jpg")?.contentType).toBe("image/jpeg");
      expect((await storage.get("products/p1/400.jpg"))?.data.toString()).toBe("jpeg bytes");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
