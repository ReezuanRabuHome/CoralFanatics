import "server-only";
import { env } from "@/env";
import { LocalStorage } from "./local-storage";

/** Where photos live. Local folder now; Cloudflare R2 behind the same interface in Phase 7. */
export interface MediaStorage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ data: Buffer; contentType: string } | null>;
  /** Removes every file under a key prefix (e.g. one photo's folder). */
  delete(prefix: string): Promise<void>;
}

export function mediaStorage(): MediaStorage {
  return new LocalStorage(env.MEDIA_DIR);
}

/** Keys are short paths of safe characters; anything else (e.g. "..") is rejected. */
export const isSafeKey = (key: string) => /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)*$/.test(key) && !key.split("/").some((p) => p === ".." || p === ".");
