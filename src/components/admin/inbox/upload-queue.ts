import { ALREADY_IN_INBOX, SERVER_BUSY } from "@/modules/media/inbox-rules";

/**
 * The Photo inbox's uploads, in the browser. Each file asks for a one-time address (with its batch, name and, when
 * the browser can work it out, its SHA-256 so a repeat isn't sent at all), then sends its bytes there. The server
 * processes one photo at a time with a short line; when the line is full it answers 503 and the file waits and tries
 * the same address again, by itself. No DOM here beyond the DataTransfer types, so it is unit tested.
 */

/** Files sent at once by one page. The server takes one at a time, with up to 4 waiting for everyone. */
export const UPLOADS_AT_ONCE = 2;
/** How long to wait when a busy server doesn't say. */
const BUSY_WAIT_MS = 5000;
/** About ten minutes of waiting at 5 s, the life of an upload address. */
const BUSY_TRIES = 120;
const DROPPED = "The upload didn't finish. Check the connection and try again.";

export type UploadFile = { name: string; type: string; size: number; body: Blob };
export type UploadResult = { state: "ready"; warning?: string } | { state: "duplicate" } | { state: "error"; error: string };
type Deps = { fetch: typeof fetch; wait: (ms: number) => Promise<void> };

const read = async (res: Response) => (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; uploadUrl?: string; warning?: string };

export async function uploadOne(file: UploadFile, opts: { batchId: string; sha256?: string }, deps: Deps): Promise<UploadResult> {
  try {
    for (let tries = 1; ; tries++) {
      const s = await read(
        await deps.fetch("/api/uploads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contentType: file.type,
            size: file.size,
            inbox: { batchId: opts.batchId, fileName: file.name, ...(opts.sha256 ? { sha256: opts.sha256 } : {}) },
          }),
        }),
      );
      if (s.error === ALREADY_IN_INBOX) return { state: "duplicate" };
      if (!s.ok || !s.uploadUrl) return { state: "error", error: s.error ?? "Couldn't start the upload." };
      for (; ; tries++) {
        const put = await deps.fetch(s.uploadUrl, { method: "PUT", headers: { "content-type": file.type }, body: file.body });
        if (put.status === 503 && tries < BUSY_TRIES) {
          // Refused before the bytes were read: the address is still good.
          const after = Number(put.headers.get("retry-after"));
          await deps.wait(after > 0 ? after * 1000 : BUSY_WAIT_MS);
          continue;
        }
        const r = await read(put);
        if (r.error === ALREADY_IN_INBOX) return { state: "duplicate" };
        if (r.error === SERVER_BUSY && tries < BUSY_TRIES) {
          // Several arrived together and the line filled while the bytes were read: that address is used up, so ask again.
          await deps.wait(BUSY_WAIT_MS);
          break;
        }
        if (!r.ok) return { state: "error", error: r.error ?? DROPPED };
        return { state: "ready", ...(r.warning ? { warning: r.warning } : {}) };
      }
    }
  } catch {
    return { state: "error", error: DROPPED };
  }
}

/** JPEG, PNG or WebP, by the browser's type or, when it gives none, by the name. */
export const isPhotoFile = (name: string, type: string) =>
  type ? ["image/jpeg", "image/png", "image/webp"].includes(type) : /\.(jpe?g|png|webp)$/i.test(name);

/** The type to send for a file whose browser type is empty (some folder drops), from its name. */
export const typeOf = (name: string, type: string) => type || (/\.png$/i.test(name) ? "image/png" : /\.webp$/i.test(name) ? "image/webp" : "image/jpeg");

/** The file's SHA-256 as hex, or undefined where the browser can't (an insecure address). */
export async function sha256Hex(blob: Blob): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return undefined;
  const digest = await subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Entry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (f: File) => void, fail?: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (e: Entry[]) => void, fail?: (e: unknown) => void) => void };
};

async function walk(entry: Entry): Promise<File[]> {
  if (entry.isFile && entry.file) return [await new Promise<File>((ok, fail) => entry.file!(ok, fail))];
  if (!entry.isDirectory || !entry.createReader) return [];
  const reader = entry.createReader();
  const out: File[] = [];
  // A folder's entries come in batches (100 at a time in Chrome) until an empty one.
  for (;;) {
    const batch = await new Promise<Entry[]>((ok, fail) => reader.readEntries(ok, fail));
    if (!batch.length) return out;
    for (const e of batch) out.push(...(await walk(e)));
  }
}

/** The files of a drop: folders are walked (where the browser allows), else the dropped files as they are. */
export async function filesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  const entries = [...(dt.items ?? [])]
    .filter((i) => i.kind === "file")
    .map((i) => (i as DataTransferItem & { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.() ?? null);
  if (entries.length && entries.every(Boolean)) return (await Promise.all(entries.map((e) => walk(e!)))).flat();
  return [...(dt.files ?? [])];
}
