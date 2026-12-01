import { prisma } from "@/lib/db";
import { isSafeKey, mediaStorage } from "@/modules/media/storage";
import { WIDTHS } from "@/modules/media/widths";
import { visibleProductWhere, visibleSpecimenWhere } from "@/modules/storefront/visibility";

/**
 * Public photos for the shop: GET /media/<key base>/<width>.<webp|jpg>.
 *
 * Served only while the photo belongs to a coral or product shoppers can see (one rule, shared with the
 * shop pages: src/modules/storefront/visibility.ts). Keys never change once made, so a served photo is
 * cached by browsers and the CDN for a year. Anything else is a 404 marked no-store, so a CDN never
 * keeps a "not found" for a photo that is published a moment later.
 *
 * Only size addresses are public: there is no address for the full-size copy (full.jpg). But a size
 * wider than the photo itself was never made (photos are never enlarged), so that size is answered with
 * the full-size copy. This is intended: the copy is metadata-free like every size, and it is narrower
 * than the size asked for. In practice this is any size above the photo's width, e.g. 2400 for a photo
 * under 2400 px wide. The admin's own route (/api/media) is unchanged.
 *
 * Any query string is a 404 before anything is read (security review L6): the CDN caches by the whole address, so
 * "?n=1", "?n=2"… would each miss the cache and make the server fetch the photo again. The shop's own addresses
 * (mediaUrl in widths.ts) never carry one.
 */
const FILE = new RegExp(`^(.+)/(${WIDTHS.join("|")})\\.(webp|jpg)$`);
const IMMUTABLE = "public, max-age=31536000, immutable";

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  if (req.url.includes("?")) return notFound();
  const key = (await params).key.join("/");
  const m = FILE.exec(key);
  if (!m || !isSafeKey(key)) return notFound();
  const keyBase = m[1]!;
  const width = Number(m[2]);

  const photo = await prisma.productImage.findFirst({
    where: { r2KeyBase: keyBase, OR: [{ specimen: visibleSpecimenWhere }, { product: visibleProductWhere }] },
    select: { width: true },
  });
  if (!photo) return notFound();

  const storage = mediaStorage();
  let file: Awaited<ReturnType<typeof storage.get>>;
  try {
    // A size wider than the photo wasn't made: answer with the full-size copy, which is narrower than asked.
    file = width > photo.width ? await storage.get(`${keyBase}/full.jpg`) : await storage.get(key);
  } catch (e) {
    // Storage down, slow or misconfigured: a 503 nobody keeps, never an error a cache could hold for a year
    // (re-review N8). The message names the operation, key and status only.
    console.error(`[media] serving ${key} failed: ${e instanceof Error ? `${e.name}: ${e.message}` : "unknown error"}`);
    return new Response("Photo storage isn't answering. Try again in a minute.", {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "60" },
    });
  }
  if (!file) return notFound();
  return new Response(new Uint8Array(file.data), { headers: { "content-type": file.contentType, "cache-control": IMMUTABLE } });
}
