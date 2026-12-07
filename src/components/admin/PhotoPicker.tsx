"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Camera, ImagePlus, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { limitConcurrency } from "@/lib/queue";
import { mediaUrl } from "./CoralCard";

type Item = {
  key: string;
  preview: string;
  /** Missing for a photo placed from the Photo inbox (already on the server). */
  file?: File;
  fromInbox?: boolean;
  state: "uploading" | "ready" | "error";
  uploadId?: string;
  warning?: string;
  error?: string;
};

// One photo at a time: each is processed on the server at full size, and a weak connection at the
// tank does better with one upload than eight.
const oneAtATime = limitConcurrency(1);

async function upload(file: File): Promise<{ uploadId: string; warning?: string }> {
  const slot = await fetch("/api/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contentType: file.type, size: file.size }),
  });
  const s = (await slot.json().catch(() => ({ ok: false, error: "Couldn't start the upload." }))) as { ok: boolean; error?: string; uploadUrl?: string };
  if (!s.ok || !s.uploadUrl) throw new Error(s.error ?? "Couldn't start the upload.");
  const put = await fetch(s.uploadUrl, { method: "PUT", headers: { "content-type": file.type }, body: file });
  const r = (await put.json().catch(() => ({ ok: false, error: "The upload didn't finish." }))) as {
    ok: boolean;
    error?: string;
    uploadId?: string;
    warning?: string;
  };
  if (!r.ok || !r.uploadId) throw new Error(r.error ?? "The upload didn't finish.");
  return { uploadId: r.uploadId, warning: r.warning };
}

/**
 * Takes or picks photos and uploads each one straight away into the user's holding area, so a weak
 * connection at the tank doesn't lose them. Reports the ready upload IDs, in order, to the parent.
 * Buttons only (no dragging), so it works with touch on iPad and phone.
 * `initial` are photos ticked in the Photo inbox: they start in place, in the order ticked, and can be moved or
 * taken off (they then stay in the inbox).
 */
export function PhotoPicker({
  max,
  onChange,
  existing = 0,
  initial = [],
}: {
  max: number;
  onChange: (uploadIds: string[], busy: boolean) => void;
  existing?: number;
  initial?: { uploadId: string; keyBase: string }[];
}) {
  const [items, setItems] = useState<Item[]>(() =>
    initial.map((p, i) => ({ key: `i${i}`, preview: mediaUrl(p.keyBase, 400), fromInbox: true, state: "ready", uploadId: p.uploadId })),
  );
  const seq = useRef(0);
  const room = max - existing - items.length;

  useEffect(() => {
    onChange(
      items.filter((i) => i.state === "ready").map((i) => i.uploadId!),
      items.some((i) => i.state === "uploading"),
    );
  }, [items, onChange]);

  const patch = (key: string, p: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i)));

  function start(item: Item) {
    const file = item.file;
    if (!file) return;
    patch(item.key, { state: "uploading", error: undefined });
    oneAtATime(() => upload(file)).then(
      (r) => patch(item.key, { state: "ready", uploadId: r.uploadId, warning: r.warning }),
      (e: Error) => patch(item.key, { state: "error", error: e.message }),
    );
  }

  function add(files: FileList | null) {
    const picked = Array.from(files ?? []).slice(0, Math.max(0, room));
    const next = picked.map((file) => ({ key: `p${++seq.current}`, preview: URL.createObjectURL(file), file, state: "uploading" as const }));
    setItems((list) => [...list, ...next]);
    next.forEach(start);
  }

  const move = (i: number, d: -1 | 1) =>
    setItems((list) => {
      const copy = [...list];
      [copy[i], copy[i + d]] = [copy[i + d]!, copy[i]!];
      return copy;
    });

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <label
          className={`inline-flex h-11 cursor-pointer items-center gap-2 rounded-[6px] bg-accent px-4 font-semibold text-accent-fg ${room <= 0 ? "pointer-events-none opacity-40" : ""}`}
        >
          <Camera className="size-4" aria-hidden />
          Take photos
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            multiple
            className="sr-only"
            onChange={(e) => (add(e.target.files), (e.target.value = ""))}
          />
        </label>
        <label
          className={`inline-flex h-11 cursor-pointer items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg ${room <= 0 ? "pointer-events-none opacity-40" : ""}`}
        >
          <ImagePlus className="size-4" aria-hidden />
          Choose from library
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="sr-only"
            onChange={(e) => (add(e.target.files), (e.target.value = ""))}
          />
        </label>
      </div>
      <p className="mt-2 text-[13px] text-fg-2">JPEG, PNG or WebP, up to 25 MB each. Up to {max} photos; the first is the main photo.</p>
      {items.length > 0 && (
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((it, i) => (
            <li key={it.key} className="overflow-hidden rounded-[10px] border border-line bg-surface-2">
              <div className="relative aspect-square bg-[#06090b]">
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview of the picked file */}
                <img src={it.preview} alt={`Photo ${existing + i + 1}`} className="size-full object-cover" />
                {i === 0 && existing === 0 && <span className="absolute top-2 left-2 rounded-[6px] bg-surface/90 px-2 py-0.5 text-[12px]">Main photo</span>}
              </div>
              <div className="space-y-1.5 p-2 text-[12px]">
                {it.state === "uploading" && <p className="text-fg-2">Uploading…</p>}
                {it.state === "ready" && <p className="text-[#8fe0b4]">{it.fromInbox ? "From the photo inbox" : "Uploaded"}</p>}
                {it.warning && <p className="text-attention">{it.warning}</p>}
                {it.state === "error" && (
                  <p role="alert" className="text-[13px] font-semibold text-[#f5a090]">
                    {it.error}
                  </p>
                )}
                <div className="flex flex-wrap gap-1">
                  <Button type="button" variant="ghost" size="sm" aria-label={`Move photo ${i + 1} left`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowLeft aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Move photo ${i + 1} right`}
                    disabled={i === items.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowRight aria-hidden />
                  </Button>
                  {it.state === "error" && (
                    <Button type="button" variant="ghost" size="sm" aria-label={`Retry photo ${i + 1}`} onClick={() => start(it)}>
                      <RotateCcw aria-hidden />
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove photo ${i + 1}`}
                    onClick={() => setItems((l) => l.filter((x) => x.key !== it.key))}
                  >
                    <X aria-hidden />
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
