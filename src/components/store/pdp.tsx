"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { MediaPhoto } from "@/components/MediaPhoto";
import { Photo } from "@/components/Photo";
import type { PhotoRef } from "@/modules/storefront/types";

/** Large single image with quiet dot pagination. */
export function Gallery({
  labels: slotLabels,
  tone,
  note,
  photos = [],
}: {
  labels: string[];
  tone: "specimen" | "light" | "white";
  note?: string;
  /** File paths (sample photos) or photos from the photo store. */
  photos?: (string | PhotoRef)[];
}) {
  const [i, setI] = useState(0);
  // Real photos replace the placeholder slots; with photos we show only those.
  const labels = photos.length ? photos.map((_, n) => slotLabels[n] ?? `Photo ${n + 1}`) : slotLabels;
  return (
    <div className="lg:sticky lg:top-20">
      <div className="relative overflow-hidden rounded-[28px]">
        {typeof photos[i] === "object" ? (
          <MediaPhoto
            photo={photos[i] as PhotoRef}
            alt={labels[i] ?? ""}
            tone={tone}
            className={tone === "white" ? "!bg-white" : ""}
            sizes="(min-width: 1024px) 55vw, 100vw"
            priority
          />
        ) : (
          <Photo
            src={photos[i] as string | undefined}
            alt={labels[i] ?? ""}
            tone={tone}
            className={tone === "white" ? "!bg-white" : ""}
            sizes="(min-width: 1024px) 55vw, 100vw"
            priority
          />
        )}
        {note && <p className="absolute top-4 right-4 rounded-full bg-black/45 px-3 py-1 text-[12px] font-medium text-white/90 backdrop-blur-md">{note}</p>}
      </div>
      {labels.length > 1 && (
        <div className="mt-5 flex justify-center gap-2.5" role="tablist" aria-label="Images">
          {labels.map((l, n) => (
            <button
              key={l}
              role="tab"
              aria-selected={n === i}
              aria-label={`Image ${n + 1} of ${labels.length}`}
              onClick={() => setI(n)}
              className={`size-2 rounded-full transition-colors ${n === i ? "bg-fg" : "bg-fg/25 hover:bg-fg/45"}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function CopyId({ id }: { id: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="t-id inline-flex items-center gap-1.5 text-fg-2 hover:text-fg"
      onClick={() => {
        navigator.clipboard?.writeText(id).catch(() => {});
        setOk(true);
        setTimeout(() => setOk(false), 1500);
      }}
      aria-label={`Copy specimen ID ${id}`}
    >
      Specimen {id}
      {ok ? <Check className="size-3.5 text-accent" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** Editorial detail sections: heading left, content right, hairline between. */
export function DetailTabs({ tabs }: { tabs: { id: string; label: string; content: React.ReactNode }[] }) {
  return (
    <div className="divide-y divide-line border-y border-line">
      {tabs.map((t) => (
        <section key={t.id} className="grid gap-4 py-10 md:grid-cols-[1fr_2fr] md:gap-12 lg:py-14">
          <h2 className="t-h3 md:text-[24px]">{t.label}</h2>
          <div className="max-w-[60ch] text-[17px] leading-relaxed text-fg">{t.content}</div>
        </section>
      ))}
    </div>
  );
}
