/**
 * The display widths every photo is made in (photography spec), widest first. Shared by the photo
 * processing on the server and the shop's <picture> markup, so it holds no server code.
 */
export const WIDTHS = [2400, 1600, 1000, 600, 400] as const;
export type PhotoWidth = (typeof WIDTHS)[number];

/**
 * The widths that exist for a photo of this width, narrowest first: photos are never enlarged. A photo
 * narrower than every size (a tall, thin one) has only its full-size copy; it gets the smallest width,
 * which the photo route answers from that copy.
 */
export function photoWidths(width: number): PhotoWidth[] {
  const made = WIDTHS.filter((w) => w <= width).reverse();
  return made.length ? made : [WIDTHS[WIDTHS.length - 1]!];
}

/** The public address of one size of a published photo. */
export const mediaUrl = (keyBase: string, width: number, format: "webp" | "jpg") => `/media/${keyBase}/${width}.${format}`;
