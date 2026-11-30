"use client";

import { MediaPhoto } from "@/components/MediaPhoto";
import { Photo } from "@/components/Photo";
import type { PhotoRef } from "@/modules/storefront/types";

type Props = Omit<React.ComponentProps<typeof Photo>, "src"> & { photo?: PhotoRef | string };

/** A photo from the photo store (a PhotoRef) or a static file (the sample photos the home page still reads), in the same frame. */
export function StorePhoto({ photo, sizes = "(min-width: 1024px) 25vw, 50vw", ...rest }: Props) {
  return typeof photo === "object" ? <MediaPhoto photo={photo} sizes={sizes} {...rest} /> : <Photo src={photo} sizes={sizes} {...rest} />;
}
