"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ImagePlus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { filesFromDataTransfer, isPhotoFile, sha256Hex, typeOf, UPLOADS_AT_ONCE, uploadOne, warnBeforeLeaving } from "@/components/admin/inbox/upload-queue";
import { limitConcurrency } from "@/lib/queue";
import { ACTION_FAILED } from "@/lib/action-failed";
import { startInboxBatchAction } from "@/modules/media/actions";
import { cn } from "@/lib/cn";

const MAX_BYTES = 25 * 1024 * 1024;
type State = "waiting" | "uploading" | "ready" | "duplicate" | "error";
type Up = { key: string; file: File; order: number; state: State; batchId?: string; error?: string; warning?: string; retry?: boolean };

/** Asked before an in-app link is followed while files are still to send (the browser asks on reload or close). */
export const LEAVE_WARNING = "Photos are still uploading. Leaving this page stops the ones that haven't started. Leave anyway?";

const STATE_TEXT: Record<Exclude<State, "error">, string> = {
  waiting: "Waiting",
  uploading: "Uploading…",
  ready: "In the inbox",
  duplicate: "Already in the inbox",
};

/**
 * Adds photos to the inbox: drop files or a folder (computer), or pick several from the gallery (phone). Each file
 * shows its own progress. Two upload at a time while the page is open; a busy server is waited for, file by file.
 * Leaving the page stops the files that haven't started (they never reach the server).
 */
export function InboxUploader() {
  const router = useRouter();
  const [ups, setUps] = useState<Up[]>([]);
  const [dragging, setDragging] = useState(false);
  const seq = useRef(0);
  const run = useRef(limitConcurrency(UPLOADS_AT_ONCE));
  // The page: aborted when it is left, which stops every file still to send.
  const page = useRef(new AbortController());
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pending = ups.some((u) => u.state === "waiting" || u.state === "uploading");
  useEffect(() => {
    page.current = new AbortController();
    const current = page.current;
    return () => {
      current.abort();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!pending) return;
    window.addEventListener("beforeunload", warnBeforeLeaving);
    // Links inside the admin change pages without unloading, so the browser wouldn't ask: ask here.
    const guard = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!a || a.getAttribute("target") === "_blank" || e.defaultPrevented) return;
      if (!window.confirm(LEAVE_WARNING)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener("click", guard, true);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeLeaving);
      document.removeEventListener("click", guard, true);
    };
  }, [pending]);

  const patch = (key: string, p: Partial<Up>) => setUps((l) => l.map((u) => (u.key === key ? { ...u, ...p } : u)));
  /** The grid shows new photos a little after they land, not once per photo. */
  const refreshSoon = () => {
    refreshTimer.current ??= setTimeout(() => {
      refreshTimer.current = null;
      router.refresh();
    }, 2000);
  };

  function send(u: Up) {
    patch(u.key, { state: "waiting", error: undefined });
    const signal = page.current.signal;
    run.current(async () => {
      if (signal.aborted) return;
      patch(u.key, { state: "uploading" });
      const sha256 = await sha256Hex(u.file).catch(() => undefined);
      const r = await uploadOne(
        { name: u.file.name, type: typeOf(u.file.name, u.file.type), size: u.file.size, body: u.file },
        { batchId: u.batchId!, seq: u.order, signal, ...(sha256 ? { sha256 } : {}) },
        { fetch: (...a) => fetch(...a), wait: (ms) => new Promise((ok) => setTimeout(ok, ms)) },
      );
      if (r.state === "stopped" || signal.aborted) return;
      if (r.state === "error") patch(u.key, { state: "error", error: r.error, retry: true });
      else patch(u.key, { state: r.state, warning: r.state === "ready" ? r.warning : undefined });
      if (r.state === "ready") refreshSoon();
    });
  }

  async function add(files: File[]) {
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const made: Up[] = sorted.map((file, order) => {
      const key = `u${++seq.current}`;
      if (!isPhotoFile(file.name, file.type)) return { key, file, order, state: "error", error: "Use a JPEG, PNG or WebP photo." };
      if (file.size > MAX_BYTES) return { key, file, order, state: "error", error: "Photos can be up to 25 MB." };
      if (file.size === 0) return { key, file, order, state: "error", error: "The file is empty." };
      return { key, file, order, state: "waiting" };
    });
    setUps((l) => [...l, ...made]);
    const good = made.filter((u) => u.state === "waiting");
    if (!good.length) return;
    const fail = (error: string) => setUps((l) => l.map((u) => (good.some((g) => g.key === u.key) ? { ...u, state: "error", error } : u)));
    try {
      const b = await startInboxBatchAction({ files: good.length });
      if (!b.ok) return fail(b.error);
      const batchId = (b as unknown as { batchId: string }).batchId;
      setUps((l) => l.map((u) => (good.some((g) => g.key === u.key) ? { ...u, batchId } : u)));
      for (const g of good) send({ ...g, batchId });
    } catch {
      fail(ACTION_FAILED);
    }
  }

  const done = ups.filter((u) => u.state === "ready").length;
  const dupes = ups.filter((u) => u.state === "duplicate").length;
  const failed = ups.filter((u) => u.state === "error").length;
  const finished = ups.length > 0 && !pending;

  return (
    <section aria-label="Upload photos" className="mt-6">
      <div
        onDragOver={(e) => (e.preventDefault(), setDragging(true))}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          filesFromDataTransfer(e.dataTransfer).then(add, () => add([...e.dataTransfer.files]));
        }}
        className={cn("rounded-[10px] border border-dashed border-field p-4 sm:p-6", dragging && "border-accent bg-surface-3")}
      >
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-[6px] bg-accent px-4 font-semibold text-accent-fg focus-within:outline-2 focus-within:outline-focus">
            <ImagePlus className="size-4" aria-hidden />
            Add photos
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="sr-only"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                void add(files);
              }}
            />
          </label>
          <p className="hidden text-fg-2 sm:block">or drag photos or a whole folder here.</p>
        </div>
        <p className="mt-2 text-[13px] text-fg-2">
          JPEG, PNG or WebP, up to 25 MB each. The inbox holds up to 2,000 photos. Adding the same photos or folder again is safe: photos already in the inbox
          are skipped.
        </p>
      </div>

      {ups.length > 0 && (
        <div className="mt-4 rounded-[10px] border border-line bg-surface-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="font-semibold">
              {pending ? `Uploading: ${done} of ${ups.length} in the inbox` : `Done: ${done} of ${ups.length} in the inbox`}
              {dupes ? `, ${dupes} already there` : ""}
              {failed ? `, ${failed} not added` : ""}.
            </p>
            {finished && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setUps([])}>
                Clear this list
              </Button>
            )}
          </div>
          {pending && (
            <p className="mt-1 text-[13px] text-attention">Keep this page open until the uploads finish. Leaving stops the ones that haven&apos;t started.</p>
          )}
          <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto text-[13px]" aria-label="Uploads">
            {ups.map((u) => (
              <li key={u.key} className="flex min-h-8 flex-wrap items-center gap-x-3">
                <span className="min-w-0 flex-1 truncate">{u.file.name}</span>
                {u.state === "error" ? (
                  <span className="font-semibold text-[#f5a090]">{u.error}</span>
                ) : (
                  <span className={u.state === "ready" ? "text-[#8fe0b4]" : "text-fg-2"}>{STATE_TEXT[u.state]}</span>
                )}
                {u.warning && <span className="w-full text-attention">{u.warning}</span>}
                {u.state === "error" && u.retry && (
                  <Button type="button" variant="ghost" size="sm" aria-label={`Try ${u.file.name} again`} onClick={() => send(u)}>
                    <RotateCcw aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
