/**
 * Security headers for every response, defined once.
 * - Server builds (next start, later production on the VPS): applied by next.config.ts.
 * - Static preview on Cloudflare: written to public/_headers by scripts/write-headers.mjs.
 *
 * CSP notes: the static export needs 'unsafe-inline' for Next's inline bootstrap
 * scripts and React style attributes. Phase 2 (server) moves scripts to nonces
 * (Deliverable 9 §10). Everything else loads from our own origin only.
 * HSTS deliberately omits includeSubDomains: the shop's email subdomains on Vodien
 * must not be forced onto HTTPS by the website.
 */
export const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "Strict-Transport-Security", value: "max-age=15552000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Phase 1 prototype: keep every page out of search engines (remove at launch).
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];
