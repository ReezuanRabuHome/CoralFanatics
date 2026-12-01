import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { R2Storage, r2Endpoint } from "@/modules/media/r2-storage";
import { verifySigV4 } from "../fakes/s3-server";

/**
 * The R2 driver's addresses and signatures, with no network at all: requests are captured by a stand-in
 * fetch. The test verifier (tests/fakes/s3-server.ts) is first checked against AWS's own published SigV4
 * examples, then used on the driver's requests.
 */

const keys = { accessKeyId: "test-access-key", secretAccessKey: "test-secret-access-key-0123456789" };
const sha256 = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

type Captured = { url: string; method: string; headers: Record<string, string>; body?: Buffer };

function capturing(answer: (c: Captured) => Response = () => new Response(null, { status: 200 })) {
  const calls: Captured[] = [];
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const body = init?.body ? Buffer.from(init.body as Uint8Array) : undefined;
    const c = { url: String(input), method: init?.method ?? "GET", headers, body };
    calls.push(c);
    return answer(c);
  }) as typeof fetch;
  return { calls, fetchStub };
}

const storage = (fetchStub: typeof fetch) => new R2Storage({ accountId: "abc123def456", bucket: "cf-photos", ...keys, fetch: fetchStub, retries: 0 });

/** Turns a captured request into what the verifier needs (the host header is the URL's host, as fetch sends it). */
const asSigned = (c: Captured) => {
  const u = new URL(c.url);
  return { method: c.method, path: u.pathname, query: u.search.slice(1), headers: { ...c.headers, host: u.host }, body: c.body };
};

describe("test verifier against AWS's published SigV4 examples (S3, 24 May 2013)", () => {
  const aws = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const base = { host: "examplebucket.s3.amazonaws.com", "x-amz-date": "20130524T000000Z" };
  const auth = (signed: string, sig: string) =>
    `AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=${signed},Signature=${sig}`;

  test("GET object", () => {
    const headers = {
      ...base,
      range: "bytes=0-9",
      "x-amz-content-sha256": EMPTY_SHA256,
      authorization: auth("host;range;x-amz-content-sha256;x-amz-date", "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"),
    };
    expect(verifySigV4({ method: "GET", path: "/test.txt", query: "", headers }, aws)).toEqual({ ok: true });
    // One changed character in the signature, or a different secret, is refused.
    expect(
      verifySigV4({ method: "GET", path: "/test.txt", query: "", headers: { ...headers, authorization: headers.authorization.replace(/1$/, "2") } }, aws).ok,
    ).toBe(false);
    expect(verifySigV4({ method: "GET", path: "/test.txt", query: "", headers }, { ...aws, secretAccessKey: "wrong" }).ok).toBe(false);
  });

  test("PUT object (path with $ and a signed body)", () => {
    const body = Buffer.from("Welcome to Amazon S3.");
    const headers = {
      ...base,
      date: "Fri, 24 May 2013 00:00:00 GMT",
      "x-amz-storage-class": "REDUCED_REDUNDANCY",
      "x-amz-content-sha256": "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
      authorization: auth("date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class", "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"),
    };
    expect(sha256(body)).toBe(headers["x-amz-content-sha256"]);
    expect(verifySigV4({ method: "PUT", path: "/test%24file.text", query: "", headers, body }, aws)).toEqual({ ok: true });
    expect(verifySigV4({ method: "PUT", path: "/test%24file.text", query: "", headers, body: Buffer.from("Something else") }, aws).ok).toBe(false);
  });

  test("GET bucket (list objects, with a query)", () => {
    const headers = {
      ...base,
      "x-amz-content-sha256": EMPTY_SHA256,
      authorization: auth("host;x-amz-content-sha256;x-amz-date", "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7"),
    };
    expect(verifySigV4({ method: "GET", path: "/", query: "max-keys=2&prefix=J", headers }, aws)).toEqual({ ok: true });
  });
});

describe("R2 driver: addresses", () => {
  test("the default endpoint is the account's R2 host", () => {
    expect(r2Endpoint("abc123def456")).toBe("https://abc123def456.r2.cloudflarestorage.com");
  });

  test("an object lives at https://<account>.r2.cloudflarestorage.com/<bucket>/<key>", async () => {
    const { calls, fetchStub } = capturing();
    await storage(fetchStub).put("corals/k7f2/400.webp", Buffer.from("x"), "image/webp");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://abc123def456.r2.cloudflarestorage.com/cf-photos/corals/k7f2/400.webp");
  });

  test("an explicit endpoint (the test fake) replaces the host, nothing else", () => {
    const s = new R2Storage({ accountId: "abc123def456", bucket: "cf-photos", ...keys, endpoint: "http://127.0.0.1:9000/" });
    expect(s.objectUrl("a/b.jpg")).toBe("http://127.0.0.1:9000/cf-photos/a/b.jpg");
  });
});

describe("R2 driver: signed requests", () => {
  test("PUT carries AWS4-HMAC-SHA256 authorization, x-amz-date and the body's SHA-256, and passes the content type through", async () => {
    const { calls, fetchStub } = capturing();
    const data = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    await storage(fetchStub).put("products/p1/full.jpg", data, "image/jpeg");
    const c = calls[0]!;
    expect(c.method).toBe("PUT");
    expect(c.headers["authorization"]).toMatch(
      /^AWS4-HMAC-SHA256 Credential=test-access-key\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]*host;x-amz-content-sha256;x-amz-date[a-z0-9;-]*, Signature=[0-9a-f]{64}$/,
    );
    expect(c.headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
    expect(c.headers["x-amz-content-sha256"]).toBe(sha256(data));
    expect(c.headers["content-type"]).toBe("image/jpeg");
    // Bytes only: exactly what was given, never re-encoded.
    expect(c.body!.equals(data)).toBe(true);
    expect(verifySigV4(asSigned(c), keys)).toEqual({ ok: true });
    expect(verifySigV4(asSigned(c), { ...keys, secretAccessKey: "another-secret" }).ok).toBe(false);
  });

  test("GET and DELETE are signed over an empty body", async () => {
    const { calls, fetchStub } = capturing((c) =>
      c.method === "GET" && c.url.includes("list-type")
        ? new Response("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>")
        : new Response(null, { status: c.method === "DELETE" ? 204 : 404 }),
    );
    const s = storage(fetchStub);
    expect(await s.get("corals/k7f2/400.webp")).toBeNull();
    await s.delete("corals/k7f2");
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE", "GET"]);
    for (const c of calls) {
      expect(c.headers["x-amz-content-sha256"]).toBe(EMPTY_SHA256);
      expect(c.headers["authorization"]).toMatch(/^AWS4-HMAC-SHA256 /);
      expect(verifySigV4(asSigned(c), keys)).toEqual({ ok: true });
    }
    // The folder listing asks for everything under "<prefix>/" with ListObjectsV2.
    const list = new URL(calls[2]!.url);
    expect(list.pathname).toBe("/cf-photos");
    expect(list.searchParams.get("list-type")).toBe("2");
    expect(list.searchParams.get("prefix")).toBe("corals/k7f2/");
  });

  test("the secret never appears in a request", async () => {
    const { calls, fetchStub } = capturing();
    await storage(fetchStub).put("a/b.jpg", Buffer.from("x"), "image/jpeg");
    expect(JSON.stringify(calls[0])).not.toContain(keys.secretAccessKey);
  });
});

describe("R2 driver: unsafe keys are refused before any request", () => {
  const unsafe = [
    "corals/k7f2/my photo.jpg",
    "corals/ünïcode/400.webp",
    "corals/../secrets.txt",
    "/corals/k7f2/400.webp",
    "corals//400.webp",
    "corals/k7f2/400.webp?x=1",
    "",
  ];

  test.each(unsafe)("%j", async (key) => {
    const { calls, fetchStub } = capturing();
    const s = storage(fetchStub);
    await expect(s.put(key, Buffer.from("x"), "image/jpeg")).rejects.toThrow(/Unsafe media key/);
    expect(await s.get(key)).toBeNull();
    await expect(s.delete(key)).rejects.toThrow(/Unsafe media key/);
    expect(calls).toHaveLength(0);
  });
});
