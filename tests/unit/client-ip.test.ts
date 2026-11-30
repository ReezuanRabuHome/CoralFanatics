import { describe, expect, test } from "vitest";
import { clientIp } from "@/modules/auth/client-ip";

const h = (o: Record<string, string>) => new Headers(o);

describe("clientIp", () => {
  test("takes the right-most X-Forwarded-For entry (added by our own proxy), not the client-supplied first one", () => {
    expect(clientIp(h({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }))).toBe("203.0.113.9");
  });

  test("a single X-Forwarded-For entry is used as is", () => {
    expect(clientIp(h({ "x-forwarded-for": " 198.51.100.7 " }))).toBe("198.51.100.7");
  });

  test("a configured trusted header wins (e.g. CF-Connecting-IP behind Cloudflare)", () => {
    expect(clientIp(h({ "cf-connecting-ip": "192.0.2.4", "x-forwarded-for": "6.6.6.6, 172.68.1.1" }), "cf-connecting-ip")).toBe("192.0.2.4");
  });

  test("with a trusted header configured, a missing value is unknown (never the spoofable X-Forwarded-For)", () => {
    expect(clientIp(h({ "x-forwarded-for": "6.6.6.6" }), "cf-connecting-ip")).toBe("unknown");
  });

  test("no headers gives unknown", () => {
    expect(clientIp(h({}))).toBe("unknown");
  });
});
