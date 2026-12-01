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

const ipv4 = (s: string): number[] | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  const parts = m?.slice(1).map(Number);
  return parts && parts.every((n) => n <= 255) ? parts : null;
};

/** The eight 16-bit groups of an IPv6 address (compressed, expanded or with an IPv4 tail), or null if it isn't one. */
function ipv6(s: string): number[] | null {
  if (!/^[0-9a-f:.]+$/.test(s) || !s.includes(":")) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const last = halves.length === 2 ? tail : head;
  if (last.at(-1)?.includes(".")) {
    const v4 = ipv4(last.at(-1)!);
    if (!v4) return null;
    last.splice(-1, 1, ((v4[0]! << 8) | v4[1]!).toString(16), ((v4[2]! << 8) | v4[3]!).toString(16));
  }
  if (![...head, ...tail].every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  return [...head, ...Array<string>(Math.max(fill, 0)).fill("0"), ...tail].map((g) => parseInt(g, 16));
}

/** RFC 5952 text for eight groups: lower case, no leading zeros, the longest run of two or more zero groups as "::". */
function formatIpv6(groups: number[]): string {
  let best = { at: -1, len: 1 };
  for (let i = 0; i < 8; i++) {
    let n = 0;
    while (i + n < 8 && groups[i + n] === 0) n++;
    if (n > best.len) best = { at: i, len: n };
  }
  const hex = (g: number[]) => g.map((x) => x.toString(16)).join(":");
  return best.at < 0 ? hex(groups) : `${hex(groups.slice(0, best.at))}::${hex(groups.slice(best.at + best.len))}`;
}

/**
 * The key the rate limiters count a visitor under (security review M2). An IPv4 address is its own key. An IPv6
 * address is keyed by its /64, written as "2001:db8:1:2::/64": a home connection or a server is given a whole /64, so
 * keying by the full address would let one visitor rotate through 2^64 fresh buckets. An IPv4-mapped IPv6 address
 * ("::ffff:203.0.113.9") is keyed as the IPv4 address. Anything else ("unknown") is kept as it is. Pure.
 */
export function limiterKey(ip: string): string {
  const raw = ip.trim();
  const s = raw
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/%.*$/, "")
    .toLowerCase();
  const v4 = ipv4(s);
  if (v4) return v4.join(".");
  const g = ipv6(s);
  if (!g) return raw;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255].join(".");
  return `${formatIpv6([...g.slice(0, 4), 0, 0, 0, 0])}/64`;
}
