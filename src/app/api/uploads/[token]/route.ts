import { getActor } from "@/modules/auth/session";
import { MAX_UPLOAD_BYTES, receiveUpload } from "@/modules/media/uploads";

/** PUT the photo bytes to the one-time address. The photo is processed before this answers. */
export async function PUT(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const actor = await getActor(req.headers);
  if (!actor) return Response.json({ ok: false, error: "Sign in again." }, { status: 401 });
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD_BYTES) return Response.json({ ok: false, error: "Photos can be up to 25 MB." }, { status: 413 });
  const body = Buffer.from(await req.arrayBuffer());
  if (body.length > MAX_UPLOAD_BYTES) return Response.json({ ok: false, error: "Photos can be up to 25 MB." }, { status: 413 });
  const r = await receiveUpload(actor, (await params).token, body, req.headers.get("content-type") ?? "");
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
