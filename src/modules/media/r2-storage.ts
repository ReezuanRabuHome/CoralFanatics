import "server-only";
import { createHash } from "node:crypto";
import { AwsV4Signer } from "aws4fetch";
import { contentTypeForKey, isSafeKey, type MediaStorage } from "./storage";

/**
 * Photos in Cloudflare R2 (MEDIA_DRIVER=r2), over R2's S3-compatible API with SigV4 signing (aws4fetch).
 *
 * Bytes only: what is put is stored and returned exactly, with the content type passed through. Nothing
 * here decodes or re-encodes a photo (processing is done once, in process.ts), so colours are untouched.
 * Every key is checked with isSafeKey before any request: a key with a space, unicode, "..", or a leading
 * slash never leaves the server. Errors name the operation, the key and the HTTP status, never a secret.
 * Server-only: the keys come from src/env.ts and are never sent to the browser.
 */

export type R2Config = {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Test-only: a stand-in server. Default https://<account>.r2.cloudflarestorage.com */
  endpoint?: string;
  /** Injected in tests to capture requests; the global fetch otherwise. */
  fetch?: typeof fetch;
  /** Extra attempts after a 5xx, a 429 or a dropped connection (default 2). A request that timed out is never retried. */
  retries?: number;
  /** Per-request time limit in milliseconds (default 30 s), within the operation's deadline. */
  timeoutMs?: number;
  /**
   * One deadline for a whole operation, every attempt included: a get 20 s (a shopper's photo request, well inside
   * Cloudflare's 100 s), a put 60 s, a delete (its listing and every file) 60 s.
   */
  getDeadlineMs?: number;
  putDeadlineMs?: number;
  deleteDeadlineMs?: number;
  /** The most listing pages one delete reads (default 100, 100,000 keys; a photo has about a dozen files). */
  maxListPages?: number;
};

export const r2Endpoint = (accountId: string) => `https://${accountId}.r2.cloudflarestorage.com`;

export class R2Error extends Error {}

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const NO_BODY = new Uint8Array(0);
/** RFC 3986 encoding of one path segment, as SigV4 expects for S3. */
const encodeSegment = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const decodeXml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e as "lt"]);

/** True for an AbortSignal.timeout firing (fetch rejects with its DOMException, sometimes wrapped as the cause). */
const isTimeout = (e: unknown): boolean => {
  const err = e as { name?: string; cause?: { name?: string } } | null;
  return err?.name === "TimeoutError" || err?.cause?.name === "TimeoutError";
};

function unsafe(key: string): never {
  throw new Error(`Unsafe media key: ${key}`);
}

/**
 * Hook point for a CDN purge after photos are deleted. Public photos are served at /media/<key> with a
 * one-year immutable cache, so Cloudflare's edge can keep answering for a deleted photo until its cached
 * copy expires (keys are never reused, so this only matters when a photo must disappear at once).
 * Launch item (for the go-live runbook): if that matters to the shop, purge the photo's size addresses
 * (/media/<prefix>/<width>.webp and .jpg) here through Cloudflare's purge-by-URL API, with an API token
 * limited to cache purge on the shop's zone.
 * Deliberately a no-op until then: this code makes no call to Cloudflare's API.
 */
export async function afterDelete(prefix: string): Promise<void> {
  void prefix;
}

export class R2Storage implements MediaStorage {
  /** A true private field: the keys can't be reached through console.log, util.inspect or JSON (R2 review minor 6). */
  readonly #config: R2Config;
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly retries: number;
  private readonly timeoutMs: number;
  private readonly maxListPages: number;
  readonly deadlines: { get: number; put: number; delete: number };

  constructor(config: R2Config) {
    this.#config = config;
    this.base = `${(config.endpoint ?? r2Endpoint(config.accountId)).replace(/\/+$/, "")}/${encodeSegment(config.bucket)}`;
    this.fetchImpl = config.fetch ?? fetch;
    this.retries = config.retries ?? 2;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.maxListPages = config.maxListPages ?? 100;
    this.deadlines = { get: config.getDeadlineMs ?? 20_000, put: config.putDeadlineMs ?? 60_000, delete: config.deleteDeadlineMs ?? 60_000 };
  }

  /** https://<account>.r2.cloudflarestorage.com/<bucket>/<key>, each key segment encoded. */
  objectUrl(key: string): string {
    return `${this.base}/${key.split("/").map(encodeSegment).join("/")}`;
  }

  /**
   * Signs and sends one request before `deadline` (a Date.now() value); retries 5xx, 429 and dropped connections
   * while there is time for the pause. A request that ran out of time is not retried: R2 is then too slow, and trying
   * again only makes the caller wait longer (R2 review minor 1). Throws R2Error on any other failure.
   */
  private async send(
    method: "GET" | "PUT" | "DELETE",
    url: string,
    what: string,
    deadline: number,
    body?: Uint8Array,
    contentType?: string,
  ): Promise<Response> {
    const headers: Record<string, string> = { "x-amz-content-sha256": sha256(body ?? NO_BODY) };
    if (contentType) headers["content-type"] = contentType;
    const timedOut = () => new R2Error(`Photo storage ${method} ${what} failed: R2 didn't answer in time (timed out)`);
    for (let attempt = 0; ; attempt++) {
      const left = deadline - Date.now();
      if (left <= 0) throw timedOut();
      // Retry only when the pause still leaves time for the next attempt.
      const last = attempt >= this.retries || left - this.pauseMs(attempt) <= 0;
      let res: Response;
      try {
        // Signed afresh on each attempt, so x-amz-date is current.
        const signed = await new AwsV4Signer({
          method,
          url,
          headers,
          accessKeyId: this.#config.accessKeyId,
          secretAccessKey: this.#config.secretAccessKey,
          service: "s3",
          region: "auto",
        }).sign();
        res = await this.fetchImpl(signed.url, {
          method,
          headers: signed.headers,
          body: body as BodyInit | undefined,
          signal: AbortSignal.timeout(Math.min(this.timeoutMs, left)),
        });
      } catch (e) {
        if (isTimeout(e)) throw Object.assign(timedOut(), { cause: e });
        if (!last) {
          await this.pause(attempt);
          continue;
        }
        throw new R2Error(`Photo storage ${method} ${what} failed: R2 could not be reached`, { cause: e });
      }
      if ((res.status >= 500 || res.status === 429) && !last) {
        await res.body?.cancel();
        await this.pause(attempt);
        continue;
      }
      return res;
    }
  }

  private pauseMs(attempt: number) {
    return 100 * 2 ** attempt;
  }

  private pause(attempt: number) {
    return new Promise((r) => setTimeout(r, this.pauseMs(attempt)));
  }

  /** R2's error code from an error answer (e.g. NoSuchKey, SignatureDoesNotMatch), if it sent one. */
  private async codeOf(res: Response): Promise<string | undefined> {
    const text = await res.text().catch(() => "");
    return /<Code>([A-Za-z]{1,64})<\/Code>/.exec(text)?.[1];
  }

  /** The error for a non-2xx answer: the status and R2's error code, nothing else. */
  private async failure(res: Response, method: string, what: string, code?: string): Promise<R2Error> {
    code ??= await this.codeOf(res);
    return new R2Error(`Photo storage ${method} ${what} failed with status ${res.status}${code ? ` (${code})` : ""}`);
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    if (!isSafeKey(key)) unsafe(key);
    const res = await this.send("PUT", this.objectUrl(key), key, Date.now() + this.deadlines.put, new Uint8Array(data), contentType);
    if (!res.ok) throw await this.failure(res, "PUT", key);
    await res.body?.cancel();
  }

  /**
   * The object, or null when R2 says it isn't there (404 NoSuchKey, or a 404 with no code). Any other 404, such as
   * NoSuchBucket for a wrong R2_BUCKET, is an error, so a misconfiguration shows at once instead of as missing
   * photos (R2 review minor 3).
   */
  async get(key: string): Promise<{ data: Buffer; contentType: string } | null> {
    if (!isSafeKey(key)) return null;
    const res = await this.send("GET", this.objectUrl(key), key, Date.now() + this.deadlines.get);
    if (res.status === 404) {
      const code = await this.codeOf(res);
      if (!code || code === "NoSuchKey") return null;
      throw await this.failure(res, "GET", key, code);
    }
    if (!res.ok) throw await this.failure(res, "GET", key);
    return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? contentTypeForKey(key) };
  }

  /**
   * Removes the key itself and every object under "<prefix>/" (ListObjectsV2, page by page), all within one deadline.
   * The listing stops with an error if a continuation token comes back again or after maxListPages pages, so a
   * misbehaving server can't keep it going for ever (R2 review minor 2).
   */
  async delete(prefix: string): Promise<void> {
    if (!isSafeKey(prefix)) unsafe(prefix);
    const deadline = Date.now() + this.deadlines.delete;
    await this.deleteOne(prefix, deadline);
    const folder = `${prefix}/`;
    // The whole listing first, then the deletes, so removing objects can't shift a page under us.
    const found: string[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    for (let page = 1; ; page++) {
      const url = `${this.base}?list-type=2&prefix=${encodeURIComponent(folder)}${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
      const res = await this.send("GET", url, `list ${folder}`, deadline);
      if (!res.ok) throw await this.failure(res, "GET", `list ${folder}`);
      const xml = await res.text();
      const keys = [...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => decodeXml(m[1]!));
      // Only keys under this folder, and only safe ones (the only kind this app ever writes).
      found.push(...keys.filter((key) => key.startsWith(folder) && isSafeKey(key)));
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] : undefined;
      if (!token) break;
      token = decodeXml(token);
      if (seen.has(token)) throw new R2Error(`Photo storage listing ${folder} stopped: its continuation token repeated`);
      if (page >= this.maxListPages) throw new R2Error(`Photo storage listing ${folder} stopped: more than ${this.maxListPages} pages`);
      seen.add(token);
    }
    for (const key of found) await this.deleteOne(key, deadline);
    await afterDelete(prefix);
  }

  private async deleteOne(key: string, deadline: number): Promise<void> {
    const res = await this.send("DELETE", this.objectUrl(key), key, deadline);
    // S3 answers 204 whether or not the object existed; a 404 is also "already gone", unless the bucket itself is.
    if (res.status === 404) {
      const code = await this.codeOf(res);
      if (code === "NoSuchBucket") throw await this.failure(res, "DELETE", key, code);
      return;
    }
    if (!res.ok) throw await this.failure(res, "DELETE", key);
    await res.body?.cancel();
  }
}
