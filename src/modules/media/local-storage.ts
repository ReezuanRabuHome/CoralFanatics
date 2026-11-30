import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { isSafeKey, type MediaStorage } from "./storage";

const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".webp": "image/webp", ".png": "image/png" };

/** Photos in a private folder on the machine running the app (development and this phase). */
export class LocalStorage implements MediaStorage {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    if (!isSafeKey(key)) throw new Error(`Unsafe media key: ${key}`);
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + "/")) throw new Error(`Unsafe media key: ${key}`);
    return p;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }

  async get(key: string): Promise<{ data: Buffer; contentType: string } | null> {
    if (!isSafeKey(key)) return null;
    try {
      return { data: await readFile(this.path(key)), contentType: TYPES[extname(key)] ?? "application/octet-stream" };
    } catch {
      return null;
    }
  }

  async delete(prefix: string): Promise<void> {
    await rm(this.path(prefix), { recursive: true, force: true });
  }
}
