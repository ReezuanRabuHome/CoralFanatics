import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Card } from "@/components/ui/card";
import { requirePermission } from "@/modules/auth/session";
import { listSpecies } from "@/modules/catalog/species";

export const metadata: Metadata = { title: "Species" };

export default async function SpeciesListPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const actor = await requirePermission("catalog.edit");
  const { q } = await searchParams;
  const r = await listSpecies(actor, { q });
  if (!r.ok) throw new Error(r.error);
  return (
    <div className="mx-auto max-w-[1100px]">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Species</h1>
          <p className="mt-1 max-w-[60ch] text-fg-2">Each coral inherits its species&apos; name, Latin name, care details and description.</p>
        </div>
        <Link href="/admin/species/new" className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-accent px-4 text-[14px] font-semibold text-accent-fg">
          <Plus className="size-4" aria-hidden />
          New species
        </Link>
      </div>
      <form className="mt-5" role="search">
        <label className="sr-only" htmlFor="species-q">
          Search species
        </label>
        <input
          id="species-q"
          name="q"
          defaultValue={q}
          placeholder="Search by name or Latin name"
          className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
        />
      </form>
      <Card className="mt-5 overflow-x-auto">
        <table className="w-full min-w-[640px] text-left">
          <thead className="text-xs text-fg-2">
            <tr className="border-b border-line">
              {["Species", "Category", "Available", "Reserved", "Sold", "Status"].map((h) => (
                <th key={h} scope="col" className="px-4 py-2.5 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {r.species.map((s) => (
              <tr key={s.id} className="hover:bg-surface-3/50">
                <td className="px-4 py-3">
                  <Link href={`/admin/species/${s.id}`} className="font-semibold hover:underline">
                    {s.name}
                  </Link>
                  {s.scientificName && <p className="latin text-[13px] text-fg-2">{s.scientificName}</p>}
                </td>
                <td className="px-4 py-3 text-fg-2">{s.categoryPath}</td>
                <td className="tabular px-4 py-3">{s.counts.AVAILABLE ?? 0}</td>
                <td className="tabular px-4 py-3">{s.counts.RESERVED ?? 0}</td>
                <td className="tabular px-4 py-3">{s.counts.SOLD ?? 0}</td>
                <td className="px-4 py-3 text-fg-2">{s.status === "ARCHIVED" ? "Archived" : "Active"}</td>
              </tr>
            ))}
            {r.species.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-fg-2">
                  No species match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
