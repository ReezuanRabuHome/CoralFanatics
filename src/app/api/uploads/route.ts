import { getActor } from "@/modules/auth/session";
import { createUploadSlot } from "@/modules/media/uploads";

/** POST { contentType, size } → a one-time upload address for the signed-in admin user. */
export async function POST(req: Request) {
  const actor = await getActor(req.headers);
  if (!actor) return Response.json({ ok: false, error: "Sign in again." }, { status: 401 });
  const body = await req.json().catch(() => null);
  const r = await createUploadSlot(actor, body);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
