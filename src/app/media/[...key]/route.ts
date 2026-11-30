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
 * keeps a "not found" for a photo that is published a moment later. The full-size original is never
 * public, and the admin's own route (/api/media) is unchanged.
 */
const FILE = new RegExp(`^(.+)/(${WIDTHS.join("|")})\\.(webp|jpg)$`);
const IMMUTABLE = "public, max-age=31536000, immutable";

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

export async function GET(_req: Request, { params }: { params: Promise<{ key: string[] }> }) {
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
  // Sizes wider than the original aren't made (photos are never enlarged): those come from the full-size copy.
  const file = width > photo.width ? await storage.get(`${keyBase}/full.jpg`) : await storage.get(key);
  if (!file) return notFound();
  return new Response(new Uint8Array(file.data), { headers: { "content-type": file.contentType, "cache-control": IMMUTABLE } });
}
