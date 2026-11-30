import "server-only";
import { getCoral } from "./corals";
import { specimenHref } from "./map";
import type { SpecimenView } from "./types";

/**
 * What a coral page address leads to. A coral shoppers can't see is "notFound" whatever the address says
 * (never a redirect, so a hidden coral isn't revealed). Otherwise the one canonical address
 * (/corals/<type>/<species>/<code in lower case>) is the page; any other spelling redirects to it.
 */
export type CoralPage = { kind: "ok"; coral: SpecimenView } | { kind: "redirect"; href: string } | { kind: "notFound" };

export async function resolveCoralPage(type: string, species: string, code: string): Promise<CoralPage> {
  const coral = await getCoral(code);
  if (!coral) return { kind: "notFound" };
  const href = specimenHref(coral);
  return href === `/corals/${type}/${species}/${code}` ? { kind: "ok", coral } : { kind: "redirect", href };
}
