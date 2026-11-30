import "server-only";
import sharp, { type Metadata, type Sharp } from "sharp";
import { mediaStorage, type MediaStorage } from "./storage";

/**
 * Turns an uploaded photo into the display sizes from the photography spec. Resize and encode only:
 * no colour adjustment, no sharpening, no crop, never enlarged. Orientation is applied, the image is
 * converted to sRGB from its embedded profile, and all metadata (EXIF, GPS) is dropped from every file.
 */
export const WIDTHS = [2400, 1600, 1000, 600, 400] as const;
export const MIN_LONG_EDGE = 1000;
export const RECOMMENDED_LONG_EDGE = 2400;
const MAX_PIXELS = 50_000_000;

export class PhotoError extends Error {}

export type Processed = {
  width: number;
  height: number;
  dominantColour: string;
  blurDataUrl: string;
  warning?: string;
  files: { key: string; width: number; format: "webp" | "jpeg" }[];
};

/** The shop background: transparent areas of a PNG become this in the JPEG copies (WebP keeps transparency). */
export const FLATTEN_BACKGROUND = "#0A1733";

const hex = (n: number) => n.toString(16).padStart(2, "0");

export async function processPhoto(input: Buffer, keyBase: string, storage: MediaStorage = mediaStorage()): Promise<Processed> {
  let meta: Metadata;
  try {
    // Header only (no decoding), so our own pixel limit below gives the plain message.
    meta = await sharp(input, { limitInputPixels: false }).metadata();
  } catch {
    throw new PhotoError("This file isn't a photo.");
  }
  if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format) || !meta.width || !meta.height) throw new PhotoError("This file isn't a photo.");
  if (meta.width * meta.height > MAX_PIXELS) throw new PhotoError("This photo is too large to process.");
  const turned = (meta.orientation ?? 1) >= 5;
  const width = turned ? meta.height : meta.width;
  const height = turned ? meta.width : meta.height;
  if (Math.max(width, height) < MIN_LONG_EDGE) throw new PhotoError("This photo is too small (under 1000 px).");

  const jpegBase = (b: Sharp) => (meta.hasAlpha ? b.flatten({ background: FLATTEN_BACKGROUND }) : b);
  const base = () => sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" }).rotate().toColourspace("srgb");
  try {
    // Full size, metadata-free: kept as the original for later re-processing (no GPS ever stored).
    await storage.put(`${keyBase}/full.jpg`, await jpegBase(base()).jpeg({ quality: 95, mozjpeg: true }).toBuffer(), "image/jpeg");
    const files: Processed["files"] = [];
    for (const w of WIDTHS.filter((w) => w <= width)) {
      const resized = () => base().resize({ width: w });
      await storage.put(`${keyBase}/${w}.webp`, await resized().webp({ quality: 82 }).toBuffer(), "image/webp");
      await storage.put(`${keyBase}/${w}.jpg`, await jpegBase(resized()).jpeg({ quality: 85, mozjpeg: true }).toBuffer(), "image/jpeg");
      files.push({ key: `${keyBase}/${w}.webp`, width: w, format: "webp" }, { key: `${keyBase}/${w}.jpg`, width: w, format: "jpeg" });
    }
    const { dominant } = await base().stats();
    const blur = await base().resize({ width: 16 }).webp({ quality: 40 }).toBuffer();
    return {
      width,
      height,
      dominantColour: `#${hex(dominant.r)}${hex(dominant.g)}${hex(dominant.b)}`,
      blurDataUrl: `data:image/webp;base64,${blur.toString("base64")}`,
      ...(Math.max(width, height) < RECOMMENDED_LONG_EDGE ? { warning: "Smaller than recommended for zoom (2400 px)." } : {}),
      files: [...files.filter((f) => f.format === "webp"), ...files.filter((f) => f.format === "jpeg")],
    };
  } catch (e) {
    await storage.delete(keyBase);
    if (e instanceof PhotoError) throw e;
    throw new PhotoError("This photo couldn't be read. Try another file.");
  }
}
