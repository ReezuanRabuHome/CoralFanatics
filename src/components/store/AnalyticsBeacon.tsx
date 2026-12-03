/**
 * Cloudflare Web Analytics' beacon (free, cookieless): page views and load times, no cookies and nothing that
 * identifies a visitor. Rendered on the server, only when CF_ANALYTICS_TOKEN is set; the token is a public site token
 * (Cloudflare puts it in every page) and its shape is checked by src/env.ts. The CSP allows the script and its
 * endpoint only when the token was set at build time (security-headers.mjs).
 */
export function AnalyticsBeacon({ token }: { token: string | undefined }) {
  if (!token) return null;
  return <script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon={JSON.stringify({ token })} />;
}
