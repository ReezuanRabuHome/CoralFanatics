import { apiActor, sameOrigin } from "@/modules/auth/session";
import { PHOTO_QUEUE_FULL, photoQueueFull } from "@/modules/media/process";
import { checkUploadSlot, receiveUpload } from "@/modules/media/uploads";

const tooBig = () => Response.json({ ok: false, error: "The file is bigger than expected." }, { status: 413 });

/**
 * Reads the body up to `max` bytes, stopping (and cancelling the upload) as soon as it goes over,
 * whatever the request's Content-Length said. Returns null when it's too big.
 */
async function readAtMost(body: ReadableStream<Uint8Array> | null, max: number): Promise<Buffer | null> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
}

/** PUT the photo bytes to the one-time address. The address is checked first; the photo is processed before this answers. */
export async function PUT(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const actor = await apiActor(req);
  if (!actor) return Response.json({ ok: false, error: "Sign in again." }, { status: 401 });
  if (!sameOrigin(req)) return Response.json({ ok: false, error: "Refresh the page and try again." }, { status: 403 });
  const token = (await params).token;
  const contentType = req.headers.get("content-type") ?? "";
  const slot = await checkUploadSlot(actor, token, contentType);
  if (!slot.ok) return Response.json(slot, { status: 400 });
  if (Number(req.headers.get("content-length") ?? 0) > slot.maxBytes) return tooBig();
  // The photo line is full: refuse before reading the body, so a refused upload never sits in memory. The slot stays
  // unused; the browser asks for a new one when it tries again.
  if (photoQueueFull()) return Response.json({ ok: false, error: PHOTO_QUEUE_FULL }, { status: 503, headers: { "retry-after": "5" } });
  const body = await readAtMost(req.body, slot.maxBytes);
  if (!body) return tooBig();
  const r = await receiveUpload(actor, token, body, contentType);
  return Response.json(r, { status: r.ok ? 200 : 400 });
}
