import "server-only";
import { env } from "@/env";
import { LocalStorage } from "./local-storage";
import { R2Storage } from "./r2-storage";

/** Where photos live: a local folder (the default) or Cloudflare R2 (MEDIA_DRIVER=r2), behind one interface. */
export interface MediaStorage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ data: Buffer; contentType: string } | null>;
  /** Removes every file under a key prefix (e.g. one photo's folder). */
  delete(prefix: string): Promise<void>;
}

let r2: R2Storage | undefined;

export function mediaStorage(): MediaStorage {
  if (env.MEDIA_DRIVER === "r2") {
    // env.ts refuses MEDIA_DRIVER=r2 unless all four R2 settings are present.
    r2 ??= new R2Storage({
      accountId: env.R2_ACCOUNT_ID!,
      bucket: env.R2_BUCKET!,
      accessKeyId: env.R2_ACCESS_KEY_ID!,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
      endpoint: env.R2_ENDPOINT,
    });
    return r2;
  }
  return new LocalStorage(env.MEDIA_DIR);
}

/** Keys are short paths of safe characters; anything else (e.g. "..") is rejected. */
export const isSafeKey = (key: string) => /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)*$/.test(key) && !key.split("/").some((p) => p === ".." || p === ".");

const TYPES: Record<string, string> = { jpg: "image/jpeg", webp: "image/webp", png: "image/png" };

/** The content type a stored photo is served with, from its file extension. */
export const contentTypeForKey = (key: string) => TYPES[/\.([a-z]+)$/.exec(key)?.[1] ?? ""] ?? "application/octet-stream";
