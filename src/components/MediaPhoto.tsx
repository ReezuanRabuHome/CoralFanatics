"use client";

import { useCallback, useState } from "react";
import { preload } from "react-dom";
import { PhotoPlaceholder } from "@/components/PhotoPlaceholder";
import { mediaUrl, photoWidths } from "@/modules/media/widths";
import type { PhotoRef } from "@/modules/storefront/types";

/**
 * A published photo from the photo store (/media), or the labelled placeholder when there is none.
 * Works like Photo.tsx, which shows the static files: the same frame, object-cover crop and fade-in,
 * and photos shown exactly as they were made (resized only, never filtered).
 *
 * The sizes made at upload are already resized, so this uses a plain <picture> rather than next/image:
 * a WebP srcset over the widths that exist for this photo, with a JPEG fallback. `sizes` says how wide
 * the slot is. Photos load lazily unless `priority` (the photo at the top of the page).
 */
export function MediaPhoto({
  photo,
  sizes,
  priority = false,
  className = "",
  alt,
  ratio = "1 / 1",
  tone = "specimen",
  imgClassName = "",
  rounded = false,
  compact = false,
  position = "center",
}: {
  photo?: PhotoRef;
  sizes: string;
  priority?: boolean;
  className?: string;
  /** Overrides the photo's own description. */
  alt?: string;
  ratio?: string;
  tone?: "light" | "dark" | "specimen" | "white";
  imgClassName?: string;
  rounded?: boolean;
  compact?: boolean;
  position?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  // Photos already in the browser cache can finish loading before hydration, so also check `complete` on mount.
  const ref = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth > 0) setLoaded(true);
  }, []);

  const label = alt ?? photo?.alt ?? "";
  if (!photo) return <PhotoPlaceholder label={label} tone={tone} ratio={ratio} className={className} rounded={rounded} compact={compact} />;

  const widths = photoWidths(photo.width);
  const srcSet = (format: "webp" | "jpg") => widths.map((w) => `${mediaUrl(photo.keyBase, w, format)} ${w}w`).join(", ");
  // For browsers without srcset: a mid-sized copy.
  const mid = widths.filter((w) => w <= 1000).at(-1) ?? widths[0]!;
  const fallback = mediaUrl(photo.keyBase, mid, "jpg");
  // The photo at the top of the page starts loading with the HTML, as next/image's `priority` does.
  if (priority)
    preload(mediaUrl(photo.keyBase, mid, "webp"), { as: "image", imageSrcSet: srcSet("webp"), imageSizes: sizes, type: "image/webp", fetchPriority: "high" });

  return (
    <div className={`relative w-full overflow-hidden bg-[#06090b] ${rounded ? "rounded-2xl" : ""} ${className}`} style={{ aspectRatio: ratio }}>
      <picture>
        <source type="image/webp" srcSet={srcSet("webp")} sizes={sizes} />
        <img
          ref={ref}
          src={fallback}
          srcSet={srcSet("jpg")}
          sizes={sizes}
          alt={label}
          width={photo.width}
          height={photo.height}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : undefined}
          decoding="async"
          onLoad={() => setLoaded(true)}
          data-loaded={loaded}
          className={`img-fade object-cover ${imgClassName}`}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", color: "transparent", objectPosition: position }}
        />
      </picture>
    </div>
  );
}
