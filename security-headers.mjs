/**
 * Security headers for every response, defined once.
 * Applied by next.config.ts on production builds (next start, later the VPS).
 * The frozen Cloudflare preview (tag Phase1-Approved) wrote them to _headers.
 *
 * CSP notes: 'unsafe-inline' is still needed for Next's inline bootstrap scripts
 * and React style attributes; moving scripts to nonces is planned with the
 * production server (Deliverable 9 §10). Everything else loads from our own origin only.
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
