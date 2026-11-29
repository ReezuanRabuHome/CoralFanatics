/**
 * next/image loader for the static preview build: maps a photo + requested
 * width to the nearest pre-generated WebP (scripts/build-image-variants.mjs).
 * Other images (logo) are served as-is.
 */
const WIDTHS = [384, 640, 828, 1080, 1600, 2000];

export default function imageLoader({ src, width }: { src: string; width: number; quality?: number }): string {
  const m = src.match(/^\/photos\/(.+)\.(jpe?g|png)$/i);
  if (!m) return `${src}?w=${width}`;
  const w = WIDTHS.find((x) => x >= width) ?? WIDTHS[WIDTHS.length - 1];
  return `/_img/${w}/${m[1]}.webp`;
}
