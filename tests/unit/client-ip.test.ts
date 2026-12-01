import { describe, expect, test } from "vitest";
import { clientIp, limiterKey } from "@/modules/auth/client-ip";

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

/** Security review M2: one IPv6 /64 is one visitor (a home line or a VPS gets a whole /64), so the limiters count it as one. */
describe("limiterKey", () => {
  test("IPv4 addresses are keyed by the full address", () => {
    expect(limiterKey("203.0.113.9")).toBe("203.0.113.9");
    expect(limiterKey("203.0.113.10")).not.toBe(limiterKey("203.0.113.9"));
  });

  test("IPv6 addresses in one /64 share a key; another /64 doesn't", () => {
    expect(limiterKey("2001:db8:1:2::1")).toBe(limiterKey("2001:db8:1:2:ffff::9"));
    expect(limiterKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(limiterKey("2001:db8:1:3::1")).not.toBe(limiterKey("2001:db8:1:2::1"));
    expect(limiterKey("2001:db8:2:2::1")).not.toBe(limiterKey("2001:db8:1:2::1"));
  });

  test("compressed, expanded, upper-case and zero-padded forms of one address give one key", () => {
    const key = limiterKey("2001:db8:0:0:1::1");
    for (const form of ["2001:DB8::1:0:0:1", "2001:0db8:0000:0000:0001:0000:0000:0001", "2001:db8::1:0:0:1", "[2001:db8::1:0:0:1]", "2001:db8::1:0:0:1%eth0"])
      expect(limiterKey(form), form).toBe(key);
    expect(key).toBe("2001:db8::/64");
    expect(limiterKey("::1")).toBe("::/64");
    expect(limiterKey("fe80::1:2:3:4")).toBe("fe80::/64");
    expect(limiterKey("1:2:3:4:5:6:7:8")).toBe("1:2:3:4::/64");
  });

  test("an IPv4-mapped IPv6 address is keyed as the IPv4 address it carries", () => {
    expect(limiterKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(limiterKey("::FFFF:cb00:7109")).toBe("203.0.113.9");
    expect(limiterKey("0:0:0:0:0:ffff:203.0.113.9")).toBe("203.0.113.9");
  });

  test("an IPv6 address written with an IPv4 tail is still grouped by its /64", () => {
    expect(limiterKey("2001:db8:1:2::203.0.113.9")).toBe("2001:db8:1:2::/64");
  });

  test("anything that isn't an address is kept as it is (trimmed), so it never merges with a real one", () => {
    expect(limiterKey("unknown")).toBe("unknown");
    expect(limiterKey(" not-an-ip ")).toBe("not-an-ip");
    expect(limiterKey("1:2:3")).toBe("1:2:3");
    expect(limiterKey("2001:db8::1::2")).toBe("2001:db8::1::2");
    expect(limiterKey("999.1.1.1")).toBe("999.1.1.1");
  });
});
