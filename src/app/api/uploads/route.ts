import { apiActor, sameOrigin } from "@/modules/auth/session";
import { createUploadSlot } from "@/modules/media/uploads";

/** POST { contentType, size } → a one-time upload address for the signed-in admin user. */
export async function POST(req: Request) {
  const actor = await apiActor(req);
  if (!actor) return Response.json({ ok: false, error: "Sign in again." }, { status: 401 });
  if (!sameOrigin(req)) return Response.json({ ok: false, error: "Refresh the page and try again." }, { status: 403 });
  const body = await req.json().catch(() => null);
  const r = await createUploadSlot(actor, body);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
