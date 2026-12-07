import { ALREADY_IN_INBOX, SERVER_BUSY, SLOT_EXPIRED } from "@/modules/media/inbox-rules";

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
/** Busy waiting per file, kept well inside an upload address's 10 minutes. */
const BUSY_BUDGET_MS = 8 * 60_000;
/** A PUT cut off by the network is tried this many times in all (some browsers report an early 503 that way). */
const NETWORK_TRIES = 4;
/** New addresses per file, after one ran out or was used up by a busy refusal. */
const ADDRESSES = 5;
const DROPPED = "The upload didn't finish. Check the connection and try again.";

export type UploadFile = { name: string; type: string; size: number; body: Blob };
export type UploadResult = { state: "ready"; warning?: string } | { state: "duplicate" } | { state: "error"; error: string } | { state: "stopped" };
type Deps = { fetch: typeof fetch; wait: (ms: number) => Promise<void> };

const read = async (res: Response) => (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; uploadUrl?: string; warning?: string };

const STOPPED = { state: "stopped" } as const;

/**
 * Sends one file into the inbox. `signal` is the page: once it is left, nothing more is sent and the file reports
 * "stopped". `seq` is the file's place in its upload, which orders the inbox (the browser sorts names as people read them).
 */
export async function uploadOne(
  file: UploadFile,
  opts: { batchId: string; sha256?: string; seq?: number; signal?: AbortSignal },
  deps: Deps,
): Promise<UploadResult> {
  const stopped = () => opts.signal?.aborted === true;
  let busyWaited = 0;
  const waitBusy = async (ms: number) => {
    if (busyWaited + ms > BUSY_BUDGET_MS) return false;
    busyWaited += ms;
    await deps.wait(ms);
    return true;
  };
  try {
    for (let address = 1; ; address++) {
      if (stopped()) return STOPPED;
      const s = await read(
        await deps.fetch("/api/uploads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: opts.signal,
          body: JSON.stringify({
            contentType: file.type,
            size: file.size,
            inbox: {
              batchId: opts.batchId,
              fileName: file.name,
              ...(opts.sha256 ? { sha256: opts.sha256 } : {}),
              ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
            },
          }),
        }),
      );
      if (s.error === ALREADY_IN_INBOX) return { state: "duplicate" };
      if (!s.ok || !s.uploadUrl) return { state: "error", error: s.error ?? "Couldn't start the upload." };
      let network = 0;
      for (;;) {
        if (stopped()) return STOPPED;
        let put: Response;
        try {
          put = await deps.fetch(s.uploadUrl, { method: "PUT", headers: { "content-type": file.type }, body: file.body, signal: opts.signal });
        } catch (e) {
          if (stopped()) return STOPPED;
          if (e instanceof TypeError && ++network < NETWORK_TRIES && (await waitBusy(BUSY_WAIT_MS))) continue;
          throw e;
        }
        // Refused before the bytes were read: the address is still good.
        if (put.status === 503) {
          const after = Number(put.headers.get("retry-after"));
          if (await waitBusy(after > 0 ? after * 1000 : BUSY_WAIT_MS)) continue;
        }
        const r = await read(put);
        if (r.error === ALREADY_IN_INBOX) return { state: "duplicate" };
        // The line filled while the bytes were read (that address is used up), or the address ran out: ask again.
        if (address < ADDRESSES && ((r.error === SERVER_BUSY && (await waitBusy(BUSY_WAIT_MS))) || r.error === SLOT_EXPIRED)) break;
        if (!r.ok) return { state: "error", error: r.error ?? DROPPED };
        return { state: "ready", ...(r.warning ? { warning: r.warning } : {}) };
      }
    }
  } catch {
    return stopped() ? STOPPED : { state: "error", error: DROPPED };
  }
}

/** The browser's "leave this page?" while files are still to send (both the standard call and the older property). */
export function warnBeforeLeaving(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = "";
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
