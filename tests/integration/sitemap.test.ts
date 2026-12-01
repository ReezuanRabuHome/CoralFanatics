import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { seed } from "../../prisma/seed";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { absoluteUrl } from "@/modules/storefront/seo";
import { db, resetData } from "./helpers";

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

const urls = async () => (await sitemap()).map((e) => e.url);

describe("sitemap and robots", () => {
  test("the sitemap lists visible corals and products only", async () => {
    const before = await urls();
    // The pages: coral pages, product sections, and what is on sale.
    for (const path of [
      "/",
      "/new-arrivals",
      "/corals/sps",
      "/corals/lps",
      "/corals/soft-corals",
      "/marine-life/fish",
      "/marine-life/invertebrates",
      "/equipment",
      "/additives",
    ]) {
      expect(before, path).toContain(absoluteUrl(path));
    }
    expect(before).toContain(absoluteUrl("/corals/sps/fox-flame-acropora/cf-sps-0142"));
    expect(before).toContain(absoluteUrl("/equipment/reef-salt-mix"));
    expect(before.every((u) => u.startsWith("https://"))).toBe(true);

    // Held in a checkout, sold, unavailable, draft: none of them is listed.
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { status: "SOLD", soldAt: new Date(), soldChannel: "ONLINE" } });
    await db.specimen.update({ where: { code: "CF-SPS-0145" }, data: { status: "UNAVAILABLE", unavailableReason: "QUARANTINE" } });
    await db.specimen.update({ where: { code: "CF-SPS-0146" }, data: { status: "DRAFT" } });
    await db.specimen.update({ where: { code: "CF-SPS-0139" }, data: { status: "RESERVED" } });
    // A draft product and an archived one.
    await db.product.update({ where: { slug: "reef-salt-mix" }, data: { status: "DRAFT" } });
    await db.product.update({ where: { slug: "regal-blue-tang" }, data: { status: "ARCHIVED" } });
    // An archived species hides its corals.
    await db.product.update({ where: { slug: "hammer-coral" }, data: { status: "ARCHIVED" } });

    const after = await urls();
    for (const gone of [
      "/corals/sps/fox-flame-acropora/cf-sps-0142",
      "/corals/sps/acropora-sp/cf-sps-0145",
      "/corals/sps/lime-acropora/cf-sps-0146",
      "/corals/sps/fox-flame-acropora/cf-sps-0139",
      "/corals/lps/hammer-coral/cf-lps-0089",
      "/equipment/reef-salt-mix",
      "/marine-life/fish/regal-blue-tang",
    ]) {
      expect(after, gone).not.toContain(absoluteUrl(gone));
    }
    for (const code of ["CF-SPS-0142", "CF-SPS-0145", "CF-SPS-0146", "CF-SPS-0139", "CF-LPS-0089"]) {
      expect(
        after.filter((u) => u.toLowerCase().endsWith(code.toLowerCase())),
        code,
      ).toEqual([]);
    }
    expect(after).toContain(absoluteUrl("/equipment/nyos-quantum-protein-skimmer"));
    expect(after.length).toBeLessThan(before.length);
  });

  test("robots disallows all unless indexable", () => {
    // The test environment doesn't set SITE_INDEXABLE.
    expect(robots()).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
  });
});
