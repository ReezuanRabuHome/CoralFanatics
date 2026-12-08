"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { MediaPhoto } from "@/components/MediaPhoto";
import { useMediaQuery, useReducedMotion } from "@/lib/motion";
import type { PhotoRef } from "@/modules/storefront/types";
import { PagePhotoTransition } from "@/components/store/PhotoTransition";

/**
 * The item page's photos. On tablets and desktops: one large photo with quiet dots under it that switch it. On phones
 * (below md, livelier look part F): the same photos as a row that swipes sideways with the phone's own scrolling and
 * snaps to each photo, with the dots following the scroll position. One row serves both: wider screens clip it and the
 * dots jump it. Photos are shown as made (never filtered); the first loads with the page, the rest lazily.
 * `href` is the item's own address: the photo frame carries its transition name (part H, PhotoTransition.tsx), so a
 * clicked card's photo grows into it. On a phone the first slide is what shows on arrival.
 */
export function Gallery({
  labels: slotLabels,
  tone,
  note,
  photos = [],
  href,
}: {
  href: string;
  labels: string[];
  tone: "specimen" | "light" | "white";
  note?: string;
  photos?: PhotoRef[];
}) {
  const [i, setI] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const phone = useMediaQuery("(max-width: 767.98px)");
  // Real photos replace the placeholder slots; with photos we show only those.
  const labels = photos.length ? photos.map((_, n) => slotLabels[n] ?? `Photo ${n + 1}`) : slotLabels;
  const count = labels.length;

  // The dot follows the row's scroll position (a swipe on a phone, or a dot's jump), one update per frame.
  useEffect(() => {
    const el = track.current;
    if (!el || count < 2) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (el.clientWidth > 0) setI(Math.min(count - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth))));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [count]);

  const go = (n: number) => {
    const el = track.current;
    if (!el) return;
    setI(n);
    // Glides on a phone; jumps on wider screens (as the photo always switched there) and under reduced motion.
    el.scrollTo({ left: n * el.clientWidth, behavior: phone && !reduced ? "smooth" : "auto" });
  };

  return (
    <div className="lg:sticky lg:top-20">
      <PagePhotoTransition href={href}>
        <div className="relative overflow-hidden rounded-[28px]">
          <div
            ref={track}
            className="no-scrollbar flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain md:overflow-x-hidden"
            data-gallery=""
            // On a phone the row scrolls, so it takes keyboard focus (arrow keys scroll it) and has a name.
            {...(phone && count > 1 ? { tabIndex: 0, role: "region", "aria-label": `Photos, ${count} in all` } : {})}
          >
            {labels.map((l, n) => (
              // data-fly-source: the photo showing is the one that flies to the bag on Add to bag (fly-to-bag.ts).
              <div key={`${n}-${l}`} className="w-full shrink-0 snap-start snap-always" data-fly-source={n === i ? "" : undefined}>
                <MediaPhoto
                  photo={photos[n]}
                  alt={photos[n]?.alt || l || ""}
                  tone={tone}
                  className={tone === "white" ? "!bg-white" : ""}
                  sizes="(min-width: 1024px) 55vw, 100vw"
                  priority={n === 0}
                />
              </div>
            ))}
          </div>
          {note && <p className="absolute top-4 right-4 rounded-full bg-black/45 px-3 py-1 text-[12px] font-medium text-white/90 backdrop-blur-md">{note}</p>}
        </div>
      </PagePhotoTransition>
      {count > 1 && (
        <div className="mt-[15px] flex justify-center" role="group" aria-label="Photos" data-gallery-dots="">
          {labels.map((l, n) => (
            <button
              key={`${n}-${l}`}
              type="button"
              aria-label={`Photo ${n + 1} of ${count}`}
              aria-current={n === i ? "true" : undefined}
              onClick={() => go(n)}
              className="group p-[5px]"
            >
              <span aria-hidden className={`block size-2 rounded-full transition-colors ${n === i ? "bg-fg" : "bg-fg/25 group-hover:bg-fg/45"}`} />
            </button>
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
      aria-label={`Specimen ${id}, copy the ID`}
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
