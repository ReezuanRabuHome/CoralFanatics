import type { Metadata } from "next";
import Link from "next/link";
import { LayoutGrid, Plus, Rows3 } from "lucide-react";
import { CoralCard, mediaUrl } from "@/components/admin/CoralCard";
import { PhotoPlaceholder } from "@/components/PhotoPlaceholder";
import { SpecimenStatusPill } from "@/components/StatusBadge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listCorals } from "@/modules/livestock/service";
import type { SpecimenStatus } from "@/modules/livestock/transitions";

export const metadata: Metadata = { title: "Livestock" };

const TABS: { status?: SpecimenStatus; label: string }[] = [
  { status: "AVAILABLE", label: "Available" },
  { status: "RESERVED", label: "Reserved" },
  { status: "SOLD", label: "Sold" },
  { status: "UNAVAILABLE", label: "Unavailable" },
  { status: "DRAFT", label: "Draft" },
  { label: "All" },
];

const date = (d: Date | null) => (d ? new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", timeZone: "Asia/Singapore" }).format(d) : "—");

export default async function LivestockPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; view?: string }> }) {
  const actor = await requirePermission("livestock.status");
  const sp = await searchParams;
  const status = TABS.find((t) => t.status === sp.status)?.status ?? (sp.status === "ALL" ? undefined : sp.status ? undefined : "AVAILABLE");
  const view = sp.view === "table" ? "table" : "board";
  const r = await listCorals(actor, { status, q: sp.q });
  if (!r.ok) throw new Error(r.error);
  const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
  const link = (p: { status?: SpecimenStatus | "ALL"; view?: string }) => {
    const q = new URLSearchParams();
    const st = "status" in p ? p.status : (status ?? "ALL");
    if (st) q.set("status", st);
    if (sp.q) q.set("q", sp.q);
    if ((p.view ?? view) === "table") q.set("view", "table");
    return `/admin/livestock?${q}`;
  };
  const canAdd = await isActorAllowed(actor, "catalog.edit");

  return (
    <div className="mx-auto max-w-[1280px]">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Livestock</h1>
          <p className="mt-1 text-fg-2">Unique corals. Each one is a single physical piece with its own ID.</p>
        </div>
        {canAdd && (
          <Link
            href="/admin/livestock/new"
            className="inline-flex h-10 items-center gap-2 rounded-[6px] bg-accent px-4 text-[14px] font-semibold text-accent-fg"
          >
            <Plus className="size-4" aria-hidden />
            New coral
          </Link>
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1">
          {/* Searching for an ID or species looks across every status, whichever tab is open. */}
          <input type="hidden" name="status" value="ALL" />
          {view === "table" && <input type="hidden" name="view" value="table" />}
          <label htmlFor="coral-q" className="sr-only">
            Search by ID or species
          </label>
          <input
            id="coral-q"
            name="q"
            defaultValue={sp.q}
            placeholder="Search by ID or species"
            className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          />
        </form>
        <div className="flex rounded-[6px] border border-field p-0.5" role="group" aria-label="View">
          <Link
            href={link({ view: "board" })}
            aria-current={view === "board" ? "true" : undefined}
            aria-label="Board view"
            className={cn("grid size-9 place-items-center rounded-[4px]", view === "board" && "bg-surface-3")}
          >
            <LayoutGrid className="size-4" aria-hidden />
          </Link>
          <Link
            href={link({ view: "table" })}
            aria-current={view === "table" ? "true" : undefined}
            aria-label="Table view"
            className={cn("grid size-9 place-items-center rounded-[4px]", view === "table" && "bg-surface-3")}
          >
            <Rows3 className="size-4" aria-hidden />
          </Link>
        </div>
      </div>

      <nav aria-label="Status" className="mt-4 -mx-4 overflow-x-auto px-4">
        <ul className="flex min-w-max gap-1 border-b border-line">
          {TABS.map((t) => {
            const active = t.status === status;
            const n = t.status ? r.counts[t.status] : total;
            return (
              <li key={t.label}>
                <Link
                  href={link({ status: t.status ?? "ALL" })}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "-mb-px flex h-11 items-center gap-2 border-b-2 px-3 font-medium",
                    active ? "border-gold-text text-fg" : "border-transparent text-fg-2 hover:text-fg",
                  )}
                >
                  {t.label}
                  <span className="tabular rounded-full bg-surface-3 px-1.5 text-xs">{n}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {r.corals.length === 0 ? (
        <p className="mt-8 text-fg-2">No corals here{sp.q ? ` matching “${sp.q}”` : ""}.</p>
      ) : view === "board" ? (
        <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
          {r.corals.map((c) => (
            <li key={c.code}>
              <CoralCard c={c} />
            </li>
          ))}
        </ul>
      ) : (
        <Card className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[760px] text-left">
            <thead className="text-xs text-fg-2">
              <tr className="border-b border-line">
                {["ID", "Photo", "Species", "Price", "Status", "Listed", "Days listed"].map((h) => (
                  <th key={h} scope="col" className="px-4 py-2.5 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {r.corals.map((c) => (
                <tr key={c.code} className="hover:bg-surface-3/50">
                  <td className="px-4 py-2">
                    <Link href={`/admin/livestock/${c.code}`} className="t-id text-[13px] text-fg hover:underline">
                      {c.code}
                    </Link>
                  </td>
                  <td className="px-4 py-2">
                    <div className="size-12 overflow-hidden rounded-[6px] bg-[#06090b]">
                      {c.primaryImageKey ? (
                        // eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route
                        <img src={mediaUrl(c.primaryImageKey)} alt="" className="size-full object-cover" loading="lazy" />
                      ) : (
                        <PhotoPlaceholder label={c.code} tone="specimen" compact rounded={false} />
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2">{c.species}</td>
                  <td className="tabular px-4 py-2">{formatPrice(c.priceCents)}</td>
                  <td className="px-4 py-2">
                    <SpecimenStatusPill status={c.status} variant="admin" />
                    {c.reservedBy && <p className="mt-1 text-[12px] text-[#f5c46a]">In checkout {c.reservedBy}</p>}
                  </td>
                  <td className="px-4 py-2 text-fg-2">{date(c.publishedAt)}</td>
                  <td className="tabular px-4 py-2 text-fg-2">{c.daysListed ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
