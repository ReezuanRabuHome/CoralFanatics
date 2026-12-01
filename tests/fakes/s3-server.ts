import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * An in-process stand-in for Cloudflare R2's S3 API, for tests only: PUT, GET and DELETE of objects, and
 * GET of the bucket with list-type=2 (ListObjectsV2, used to delete every file under a photo's folder).
 * Every request must carry a valid AWS Signature Version 4 for the configured key pair; anything else is
 * refused with 403, the way R2 refuses it. The verifier below is written from the AWS spec, independently
 * of aws4fetch, and is itself checked against AWS's published examples (tests/unit/r2-signing.test.ts).
 */

const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

export type SignedRequest = {
  method: string;
  /** The path as sent, before any "?". */
  path: string;
  /** The raw query string, without the "?". */
  query: string;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body?: Buffer;
};

export type Verdict = { ok: true } | { ok: false; reason: string };

/** Checks an S3-style SigV4 Authorization header by recomputing the signature with the secret. */
export function verifySigV4(req: SignedRequest, keys: { accessKeyId: string; secretAccessKey: string }): Verdict {
  const auth = req.headers["authorization"];
  const m =
    auth &&
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request,\s*SignedHeaders=([a-z0-9;-]+),\s*Signature=([0-9a-f]{64})$/.exec(auth);
  if (!m) return { ok: false, reason: "no SigV4 authorization header" };
  const [, accessKeyId, date, region, service, signedHeaderList, signature] = m as unknown as string[];
  if (accessKeyId !== keys.accessKeyId) return { ok: false, reason: "unknown access key" };
  const amzDate = req.headers["x-amz-date"];
  if (!amzDate || !/^\d{8}T\d{6}Z$/.test(amzDate) || amzDate.slice(0, 8) !== date) return { ok: false, reason: "bad x-amz-date" };
  const payloadHash = req.headers["x-amz-content-sha256"];
  if (!payloadHash) return { ok: false, reason: "no x-amz-content-sha256" };
  const signed = signedHeaderList!.split(";");
  for (const h of ["host", "x-amz-date", "x-amz-content-sha256"]) if (!signed.includes(h)) return { ok: false, reason: `${h} is not signed` };
  if (payloadHash !== "UNSIGNED-PAYLOAD" && req.body && sha256(req.body) !== payloadHash)
    return { ok: false, reason: "body does not match x-amz-content-sha256" };

  // S3 canonical URI: each path segment URI-encoded once.
  const canonicalUri = req.path
    .split("/")
    .map((seg) => rfc3986(decodeURIComponent(seg)))
    .join("/");
  const canonicalQuery = [...new URLSearchParams(req.query)]
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([k1, v1], [k2, v2]) => (k1 < k2 ? -1 : k1 > k2 ? 1 : v1 < v2 ? -1 : v1 > v2 ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonicalHeaders = signed.map((h) => `${h}:${(req.headers[h] ?? "").trim().replace(/\s+/g, " ")}\n`).join("");
  const canonicalRequest = [req.method.toUpperCase(), canonicalUri, canonicalQuery, canonicalHeaders, signedHeaderList, payloadHash].join("\n");
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${keys.secretAccessKey}`, date!), region!), service!), "aws4_request");
  const expected = hmac(key, stringToSign);
  const given = Buffer.from(signature!, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected) ? { ok: true } : { ok: false, reason: "signature does not match" };
}

const xmlError = (code: string) => `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`;
const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type FakeS3 = {
  /** The endpoint to give R2Storage, e.g. http://127.0.0.1:53211 */
  endpoint: string;
  /** Every request received, signed or not. */
  requests: { method: string; url: string }[];
  objects: Map<string, { data: Buffer; contentType: string }>;
  /** When set, every request is answered with this status (e.g. 500) after its signature passes. */
  failWith: number | null;
  close(): Promise<void>;
};

export async function startFakeS3(opts: { bucket: string; accessKeyId: string; secretAccessKey: string; pageSize?: number }): Promise<FakeS3> {
  const objects = new Map<string, { data: Buffer; contentType: string }>();
  const requests: FakeS3["requests"] = [];
  const pageSize = opts.pageSize ?? 1000;
  const state = { failWith: null as number | null };

  const readBody = (req: IncomingMessage) =>
    new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });

  const server: Server = createServer(async (req, res) => {
    const url = req.url ?? "/";
    requests.push({ method: req.method ?? "", url });
    const body = await readBody(req);
    const [path, query = ""] = url.split("?") as [string, string?];
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(",") : v;
    const send = (status: number, payload: string | Buffer = "", type = "application/xml") => {
      res.writeHead(status, payload.length ? { "content-type": type } : {});
      res.end(payload);
    };

    const verdict = verifySigV4({ method: req.method ?? "", path, query, headers, body }, opts);
    if (!verdict.ok) return send(403, xmlError("SignatureDoesNotMatch"));
    if (state.failWith) return send(state.failWith, xmlError("InternalError"));

    const segments = path.split("/").slice(1).map(decodeURIComponent);
    if (segments[0] !== opts.bucket) return send(404, xmlError("NoSuchBucket"));
    const key = segments.slice(1).join("/");

    if (!key) {
      const params = new URLSearchParams(query);
      if (req.method !== "GET" || params.get("list-type") !== "2") return send(400, xmlError("InvalidRequest"));
      const prefix = params.get("prefix") ?? "";
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      // Like S3, the continuation token resumes after the last key returned (not at an offset).
      const after = params.get("continuation-token");
      const rest = after ? all.filter((k) => k > Buffer.from(after, "base64url").toString()) : all;
      const page = rest.slice(0, pageSize);
      const truncated = rest.length > pageSize;
      const next = Buffer.from(page.at(-1) ?? "").toString("base64url");
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${opts.bucket}</Name><Prefix>${xmlEscape(prefix)}</Prefix><KeyCount>${page.length}</KeyCount>` +
        `<IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}` +
        page.map((k) => `<Contents><Key>${xmlEscape(k)}</Key><Size>${objects.get(k)!.data.length}</Size></Contents>`).join("") +
        `</ListBucketResult>`;
      return send(200, xml);
    }

    if (req.method === "PUT") {
      objects.set(key, { data: body, contentType: headers["content-type"] ?? "application/octet-stream" });
      return send(200);
    }
    if (req.method === "GET") {
      const o = objects.get(key);
      return o ? send(200, o.data, o.contentType) : send(404, xmlError("NoSuchKey"));
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      return send(204);
    }
    return send(405, xmlError("MethodNotAllowed"));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    requests,
    objects,
    get failWith() {
      return state.failWith;
    },
    set failWith(v) {
      state.failWith = v;
    },
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
