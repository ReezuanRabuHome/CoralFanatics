/**
 * Security headers for every response, defined once.
 * Applied by next.config.ts on production builds (next start, later the VPS).
 * The frozen Cloudflare preview (tag Phase1-Approved) wrote them to _headers.
 *
 * CSP notes: 'unsafe-inline' is still needed for Next's inline bootstrap scripts
 * and React style attributes; moving scripts to nonces is planned with the
 * production server (Deliverable 9 §10). Everything else loads from our own origin only, except Cloudflare's
 * Web Analytics beacon when CF_ANALYTICS_TOKEN is set (below).
 * HSTS deliberately omits includeSubDomains: the shop's email subdomains on Vodien
 * must not be forced onto HTTPS by the website.
 */
/**
 * Cloudflare Web Analytics (free, cookieless): its beacon script and the endpoint it reports to. Allowed only when
 * CF_ANALYTICS_TOKEN is set when the shop is built (like SITE_INDEXABLE, the headers are fixed in the build), and the
 * shop's layout renders the beacon only when the token is set at run time (src/components/store/AnalyticsBeacon.tsx).
 * src/env.ts checks the token's shape.
 */
export const cloudflareAnalytics = { script: "https://static.cloudflareinsights.com", connect: "https://cloudflareinsights.com" };
export const hasAnalyticsToken = (raw) => String(raw ?? "").trim() !== "";

export const cspFor = ({ analytics = false } = {}) =>
  [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${analytics ? ` ${cloudflareAnalytics.script}` : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${analytics ? ` ${cloudflareAnalytics.connect}` : ""}`,
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

export const contentSecurityPolicy = cspFor({ analytics: hasAnalyticsToken(process.env.CF_ANALYTICS_TOKEN) });

/**
 * SITE_INDEXABLE decides whether search engines may index the shop (default: no). The same words are read by
 * src/env.ts, which also refuses anything else; this file can't import it (next.config.ts loads it as plain
 * JavaScript), so a unit test checks that both agree.
 */
export const isIndexable = (raw) =>
  ["true", "1", "yes", "on"].includes(
    String(raw ?? "")
      .trim()
      .toLowerCase(),
  );

/** The admin and the checkout stay out of search engines even when the shop itself is indexable. */
export const privateRobotsHeader = { key: "X-Robots-Tag", value: "noindex, nofollow" };

export const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "Strict-Transport-Security", value: "max-age=15552000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Until launch, keep every page out of search engines (SITE_INDEXABLE=true turns this off).
  ...(isIndexable(process.env.SITE_INDEXABLE) ? [] : [privateRobotsHeader]),
];
