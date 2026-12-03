import { afterEach, describe, expect, test, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseEnv } from "@/env";
import { AnalyticsBeacon } from "@/components/store/AnalyticsBeacon";

/**
 * Cloudflare Web Analytics (pre-launch polish, item 4): free, cookieless, and only when CF_ANALYTICS_TOKEN is set.
 * The CSP allows Cloudflare's beacon (script) and its endpoint (connect) only then; the beacon is rendered on the
 * server with the token as its only setting.
 */
const valid = { DATABASE_URL: "postgresql://u@localhost:5432/x", BETTER_AUTH_SECRET: "x".repeat(32), BETTER_AUTH_URL: "http://localhost:3000" };
// Letters and digits like a real token, but not one (and not hex, which the secrets scan would flag).
const SITE = "TestTokenForAnalyticsNotReal0001";
const TOKEN = SITE;

const cspWith = async (token: string | undefined) => {
  vi.resetModules();
  vi.stubEnv("CF_ANALYTICS_TOKEN", token ?? "");
  const mod = await import("../../security-headers.mjs");
  return {
    csp: mod.contentSecurityPolicy as string,
    header: mod.securityHeaders.find((h: { key: string }) => h.key === "Content-Security-Policy")!.value as string,
  };
};
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("Cloudflare Web Analytics", () => {
  test("the CSP allows nothing of Cloudflare's without a token", async () => {
    const { csp, header } = await cspWith(undefined);
    expect(header).toBe(csp);
    expect(csp).not.toContain("cloudflareinsights");
    expect(directive(csp, "script-src")).toBe("script-src 'self' 'unsafe-inline'");
    expect(directive(csp, "connect-src")).toBe("connect-src 'self'");
    expect((await cspWith("   ")).csp).not.toContain("cloudflareinsights");
  });

  test("with a token: the beacon's script and its endpoint, and nothing else changes", async () => {
    const { csp: without } = await cspWith(undefined);
    const { csp, header } = await cspWith(TOKEN);
    expect(header).toBe(csp);
    expect(directive(csp, "script-src")).toBe("script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com");
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https://cloudflareinsights.com");
    const others = (c: string) => c.split("; ").filter((d) => !/^(script|connect)-src /.test(d));
    expect(others(csp)).toEqual(others(without));
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    // The token itself is never in a header.
    expect(csp).not.toContain(TOKEN);
  });

  test("src/env.ts takes the token as optional, and refuses anything that isn't one", () => {
    expect(parseEnv(valid).CF_ANALYTICS_TOKEN).toBeUndefined();
    expect(parseEnv({ ...valid, CF_ANALYTICS_TOKEN: "" }).CF_ANALYTICS_TOKEN).toBeUndefined();
    expect(parseEnv({ ...valid, CF_ANALYTICS_TOKEN: TOKEN }).CF_ANALYTICS_TOKEN).toBe(TOKEN);
    for (const bad of ['abc"}<script>', "short", "x".repeat(65)])
      expect(() => parseEnv({ ...valid, CF_ANALYTICS_TOKEN: bad }), bad).toThrow(/CF_ANALYTICS_TOKEN/);
  });

  test("the beacon is Cloudflare's script with the token as JSON, deferred, and nothing without a token", () => {
    expect(renderToStaticMarkup(createElement(AnalyticsBeacon, { token: undefined }))).toBe("");
    const html = renderToStaticMarkup(createElement(AnalyticsBeacon, { token: TOKEN }));
    expect(html).toBe(
      `<script defer="" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;${TOKEN}&quot;}"></script>`,
    );
  });
});
