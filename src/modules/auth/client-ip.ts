/**
 * The visitor's IP for rate limiting. Pure, so it can be unit-tested.
 *
 * - When TRUSTED_IP_HEADER is set (production behind Cloudflare: "cf-connecting-ip"), only that
 *   header is trusted. The origin must only accept traffic from that proxy (Phase 7 checklist).
 * - Otherwise the right-most X-Forwarded-For entry: the one our own reverse proxy (Caddy) added.
 *   The first entry is whatever the client sent, so it is never used.
 */
export function clientIp(headers?: Headers | null, trustedHeader: string | undefined = process.env.TRUSTED_IP_HEADER): string {
  if (trustedHeader) return headers?.get(trustedHeader)?.trim() || "unknown";
  const forwarded = headers
    ?.get("x-forwarded-for")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return forwarded?.at(-1) || headers?.get("x-real-ip")?.trim() || "unknown";
}
