import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import nextConfig from "../../next.config";
import { seed } from "../../prisma/seed";
import { getCoral } from "@/modules/storefront/corals";
import { resolveCoralPage } from "@/modules/storefront/coral-page";
import { specimenHref } from "@/modules/storefront/map";
import { BagProvider } from "@/components/store/bag";
import CoralPage from "@/app/(store)/corals/[type]/[species]/[code]/page";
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
    // A unique piece of a species outside Corals (a unique fish has a code too) has no coral page.
    const fish = await db.category.findFirst({ where: { slug: "fish" } });
    expect(fish, "the seed has a Fish category").not.toBeNull();
    await db.product.update({ where: { slug: "fox-flame-acropora" }, data: { categoryId: fish!.id } });
    expect(await resolveCoralPage("sps", "fox-flame-acropora", "cf-sps-0142")).toEqual({ kind: "notFound" });
  });

  test("/corals/mushrooms redirects to soft corals with the Mushrooms filter", async () => {
    const rules = await nextConfig.redirects!();
    expect(rules.filter((r) => r.source === "/corals/mushrooms")).toEqual([
      { source: "/corals/mushrooms", destination: "/corals/soft-corals?type=Mushrooms", permanent: true },
    ]);
  });

  const html = async (code: string) => {
    const c = (await getCoral(code))!;
    return renderToStaticMarkup(
      createElement(BagProvider, null, await CoralPage({ params: Promise.resolve({ type: c.type, species: c.speciesSlug, code: c.code.toLowerCase() }) })),
    );
  };
  const rows = (page: string) => [...page.matchAll(/<dt[^>]*>([^<]*)<\/dt>/g)].map((m) => m[1]);

  test("the Size row shows the size as typed and is left out when there is none; there is no Tank row", async () => {
    expect(rows(await html("CF-SPS-0142"))).toEqual(["Size", "Lighting", "Flow", "Placement", "Care", "Growth"]);
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { sizeNote: null } });
    const page = await html("CF-SPS-0142");
    expect(rows(page)).not.toContain("Size");
    expect(rows(page)).not.toContain("Tank");
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { sizeNote: "3–4 cm" } });
    expect(await html("CF-SPS-0142")).toContain("3–4 cm");
  });

  test("the species description replaces the placeholder sentence, and empty notes leave no empty paragraph", async () => {
    expect(await html("CF-SPS-0142")).toContain("will be written by the shop");
    await db.product.update({
      where: { slug: "fox-flame-acropora" },
      data: { descriptionJson: { text: "A **hardy** colony.\n\n- Likes flow\n- Likes light" } },
    });
    const page = await html("CF-SPS-0142");
    expect(page).not.toContain("will be written by the shop");
    expect(page).toContain("<strong>hardy</strong>");
    expect(page).toContain("<li><span>Likes flow</span></li>");
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { specimenNotes: null } });
    expect(await html("CF-SPS-0142")).not.toContain("<p></p>");
  });
});
