import { afterAll, beforeEach, describe, expect, test } from "vitest";
import nextConfig from "../../next.config";
import { seed } from "../../prisma/seed";
import { getCoral } from "@/modules/storefront/corals";
import { resolveCoralPage } from "@/modules/storefront/coral-page";
import { specimenHref } from "@/modules/storefront/map";
import { db, resetData } from "./helpers";

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

describe("coral pages", () => {
  test("the coral page redirects a wrong species or upper-case code to the canonical URL", async () => {
    const coral = (await getCoral("CF-SPS-0142"))!;
    const canonical = specimenHref(coral);
    expect(canonical).toBe("/corals/sps/fox-flame-acropora/cf-sps-0142");
    expect(await resolveCoralPage("sps", "fox-flame-acropora", "cf-sps-0142")).toMatchObject({ kind: "ok", coral: { code: "CF-SPS-0142" } });

    for (const [type, species, code] of [
      ["sps", "wrong-species", "cf-sps-0142"], // species moved or typed by hand
      ["lps", "fox-flame-acropora", "cf-sps-0142"], // wrong type
      ["sps", "fox-flame-acropora", "CF-SPS-0142"], // upper-case code
      ["mushrooms", "fox-flame-acropora", "cf-sps-0142"], // the retired Mushrooms page
    ] as const) {
      expect(await resolveCoralPage(type, species, code), `${type}/${species}/${code}`).toEqual({ kind: "redirect", href: canonical });
    }
  });

  test("an unavailable coral's page is 404", async () => {
    await db.specimen.update({ where: { code: "CF-SPS-0145" }, data: { status: "UNAVAILABLE", unavailableReason: "QUARANTINE" } });
    await db.specimen.update({ where: { code: "CF-SPS-0146" }, data: { status: "DRAFT" } });
    // Never a redirect, even when the address is also wrong: the page must not reveal that the coral exists.
    for (const [type, species, code] of [
      ["sps", "fox-flame-acropora", "cf-sps-0145"],
      ["lps", "wrong", "CF-SPS-0145"],
      ["sps", "lime-acropora", "cf-sps-0146"],
      ["sps", "x", "cf-sps-9999"],
      ["sps", "x", "'; drop table x; --"],
    ] as const) {
      expect(await resolveCoralPage(type, species, code), `${type}/${species}/${code}`).toEqual({ kind: "notFound" });
    }
    // Unique fish have codes too, but no coral page.
    const fish = await db.specimen.findFirst({ where: { code: { startsWith: "CF-FSH-" } } });
    if (fish) expect(await resolveCoralPage("sps", "x", fish.code.toLowerCase())).toEqual({ kind: "notFound" });
  });

  test("/corals/mushrooms redirects to soft corals with the Mushrooms filter", async () => {
    const rules = await nextConfig.redirects!();
    expect(rules.filter((r) => r.source === "/corals/mushrooms")).toEqual([
      { source: "/corals/mushrooms", destination: "/corals/soft-corals?type=Mushrooms", permanent: true },
    ]);
  });
});
