/**
 * Pre-generates resized WebP copies of public/photos/*.jpg into public/_img/<width>/.
 * Used by the static preview build (no on-the-fly image server), and mirrors the
 * production plan of generating image sizes at upload time (Deliverable 9 §4).
 * Colour is untouched: resize + encode only.
 */
import { readdir, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

export const WIDTHS = [384, 640, 828, 1080, 1600, 2000];
const SRC = "public/photos";
const OUT = "public/_img";

const files = (await readdir(SRC)).filter((f) => /\.(jpe?g|png)$/i.test(f));
let made = 0;
for (const file of files) {
  const input = path.join(SRC, file);
  const { width: original } = await sharp(input).metadata();
  for (const w of WIDTHS) {
    const dir = path.join(OUT, String(w));
    await mkdir(dir, { recursive: true });
    const out = path.join(dir, file.replace(/\.(jpe?g|png)$/i, ".webp"));
    try {
      if ((await stat(out)).mtimeMs >= (await stat(input)).mtimeMs) continue; // up to date
    } catch {}
    await sharp(input)
      .resize({ width: Math.min(w, original ?? w), withoutEnlargement: true })
      .webp({ quality: 78 })
      .toFile(out);
    made++;
  }
}
console.log(`image variants: ${files.length} photos × ${WIDTHS.length} widths (${made} generated)`);
