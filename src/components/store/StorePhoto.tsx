"use client";

import { MediaPhoto } from "@/components/MediaPhoto";
import type { PhotoRef } from "@/modules/storefront/types";

type Props = Omit<React.ComponentProps<typeof MediaPhoto>, "photo"> & { photo?: PhotoRef };

/** A photo from the photo store (or the labelled placeholder when there is none), with the sizes a card or list row needs. */
export function StorePhoto({ photo, sizes = "(min-width: 1024px) 25vw, 50vw", ...rest }: Props) {
  return <MediaPhoto photo={photo} sizes={sizes} {...rest} />;
}
