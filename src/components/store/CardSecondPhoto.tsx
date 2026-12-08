"use client";

import { useEffect, useRef, useState } from "react";
import { MediaPhoto } from "@/components/MediaPhoto";
import type { PhotoRef } from "@/modules/storefront/types";

/**
 * A card's second photo (livelier look, part D), stacked exactly on the first in the same frame and crop. It is only
 * fetched once the shopper shows interest in the card (pointer, keyboard focus, or the card centred on a phone), and it
 * fades in (opacity only, globals.css .card-photo-b) while the card is hovered, focused or centred. Never tinted or
 * filtered. Decorative: the card's link already names the item.
 */
export function CardSecondPhoto({ photo, ...rest }: { photo: PhotoRef } & Omit<React.ComponentProps<typeof MediaPhoto>, "photo" | "alt" | "priority">) {
  const ref = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState(false);

  useEffect(() => {
    const card = ref.current?.closest("[data-card]");
    if (!card) return;
    const want = () => setWanted(true);
    const events = ["pointerenter", "focusin", "cardcentre"] as const;
    events.forEach((e) => card.addEventListener(e, want, { once: true }));
    return () => events.forEach((e) => card.removeEventListener(e, want));
  }, []);

  return (
    <div ref={ref} aria-hidden className="card-photo-b" data-second-photo="">
      {wanted && <MediaPhoto photo={photo} alt="" {...rest} />}
    </div>
  );
}
