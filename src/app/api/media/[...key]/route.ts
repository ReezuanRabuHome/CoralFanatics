import { getActor, isActorAllowed } from "@/modules/auth/session";
import { isSafeKey, mediaStorage } from "@/modules/media/storage";

/** Photos for signed-in admin users only in Phase 3 (public serving comes with the storefront in Phase 4). */
export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const notFound = () => new Response("Not found", { status: 404 });
  const actor = await getActor(req.headers);
  if (!actor || !(await isActorAllowed(actor, "catalog.edit"))) return notFound();
  const key = (await params).key.join("/");
  if (!isSafeKey(key)) return notFound();
  // A size larger than a small original wasn't made (never enlarged): fall back to the full-size copy.
  const file =
    (await mediaStorage().get(key)) ?? (/\/\d+\.(webp|jpg)$/.test(key) ? await mediaStorage().get(key.replace(/\/\d+\.(webp|jpg)$/, "/full.jpg")) : null);
  if (!file) return notFound();
  return new Response(new Uint8Array(file.data), { headers: { "content-type": file.contentType, "cache-control": "private, max-age=3600" } });
}
