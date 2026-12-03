import "server-only";
import sharp, { type Metadata, type Sharp } from "sharp";
import { limitConcurrency, QueueFullError } from "@/lib/queue";
import { deleteQuietly, mediaStorage, type MediaStorage } from "./storage";
import { WIDTHS } from "./widths";

// libvips' operation cache keeps decoded pixels around between calls; photos are processed once, so it only costs memory.
sharp.cache(false);

/**
 * Turns an uploaded photo into the display sizes from the photography spec. Resize and encode only:
 * no colour adjustment, no sharpening, no crop, never enlarged. Orientation is applied, the image is
 * converted to sRGB from its embedded profile, and all metadata (EXIF, GPS) is dropped from every file.
 */
export const MIN_LONG_EDGE = 1000;
export const RECOMMENDED_LONG_EDGE = 2400;
/**
 * The largest photo processed (50 MP, so a 48 MP phone photo still works). Checked from the header before decoding,
 * and again by sharp itself (limitInputPixels) on every decode.
 */
const MAX_PIXELS = 50_000_000;
/**
 * One photo at a time in this process, whoever asks (uploads, the seed): a 50 MP photo can take a few hundred MB while
 * it is decoded, and two at once could run the app container out of memory (security review L5).
 *
 * Each photo waiting its turn holds its whole upload (up to 25 MB) in memory, so the line is capped too: at most
 * MAX_WAITING_PHOTOS wait, and the next is refused at once with PHOTO_QUEUE_FULL (the upload route checks before it
 * reads the body, and processPhoto refuses again in case several arrive together).
 */
export const MAX_WAITING_PHOTOS = 4;
export const PHOTO_QUEUE_FULL = "Too many photos are uploading at once. Please wait a moment and try again.";
const oneAtATime = limitConcurrency(1, { maxWaiting: MAX_WAITING_PHOTOS });

/** True when a photo sent now would be refused: one is being processed and MAX_WAITING_PHOTOS are waiting. */
export const photoQueueFull = () => oneAtATime.full();

export class PhotoError extends Error {}
/** The photo was fine but couldn't be saved (photo storage is down or refused it). */
export const STORAGE_FAILED = "The photo couldn't be saved just now. Try again in a few minutes.";
class StorageFailure extends Error {}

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

export function processPhoto(input: Buffer, keyBase: string, storage: MediaStorage = mediaStorage()): Promise<Processed> {
  return oneAtATime(() => processOne(input, keyBase, storage)).catch((e: unknown) => {
    throw e instanceof QueueFullError ? new PhotoError(PHOTO_QUEUE_FULL) : e;
  });
}

async function processOne(input: Buffer, keyBase: string, storage: MediaStorage): Promise<Processed> {
  // Storage errors are told apart from unreadable photos: an outage must not read "try another file".
  const save = async (key: string, data: Buffer, type: string) => {
    try {
      await storage.put(key, data, type);
    } catch (e) {
      throw new StorageFailure(e instanceof Error ? e.message : "put failed", { cause: e });
    }
  };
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
    await save(`${keyBase}/full.jpg`, await jpegBase(base()).jpeg({ quality: 95, mozjpeg: true }).toBuffer(), "image/jpeg");
    const files: Processed["files"] = [];
    for (const w of WIDTHS.filter((w) => w <= width)) {
      const resized = () => base().resize({ width: w });
      await save(`${keyBase}/${w}.webp`, await resized().webp({ quality: 82 }).toBuffer(), "image/webp");
      await save(`${keyBase}/${w}.jpg`, await jpegBase(resized()).jpeg({ quality: 85, mozjpeg: true }).toBuffer(), "image/jpeg");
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
    // Best effort: with storage down this fails too, and the half-made sizes are left for nobody (they have no row).
    await deleteQuietly(keyBase, storage);
    if (e instanceof PhotoError) throw e;
    if (e instanceof StorageFailure) {
      console.error(`[media] saving ${keyBase} failed: ${e.message}`);
      throw new PhotoError(STORAGE_FAILED);
    }
    throw new PhotoError("This photo couldn't be read. Try another file.");
  }
}
