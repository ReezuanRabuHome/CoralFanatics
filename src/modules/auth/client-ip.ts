/**
 * The visitor's IP for rate limiting. Pure, so it can be unit-tested.
 *
 * - When TRUSTED_IP_HEADER is set, only that header is trusted. Anyone who can reach the server without going
 *   through the proxy that sets it can then pick their own address, so production leaves it unset.
 * - Otherwise the right-most X-Forwarded-For entry: the one our own reverse proxy (Caddy) added. In production Caddy
 *   sends exactly one, the visitor (CF-Connecting-IP only from Cloudflare's ranges, deploy/Caddyfile).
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
