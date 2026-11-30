"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { FilterEditor } from "./filters";
import { useParamsNav } from "./nav";
import { SortSelect } from "./SortMenu";
import { addressValue, appliedValue, type SortOption, type TableColumn } from "./types";

/** Phone: one panel with every column's filter and the sort, applied together with Show results. */
export function FilterPanel({
  columns,
  sorts,
  defaultSortLabel,
  className,
}: {
  columns: TableColumn[];
  sorts: SortOption[];
  defaultSortLabel: string;
  className?: string;
}) {
  const sp = useSearchParams();
  const nav = useParamsNav();
  const filterable = columns.filter((c) => c.filter);
  const read = () => ({
    sort: sp.get("sort") ? `${sp.get("sort")}:${sp.get("dir") === "desc" ? "desc" : "asc"}` : "",
    ...Object.fromEntries(filterable.map((c) => [c.filter!.param, appliedValue(c.filter!, sp.get(c.filter!.param))])),
  });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>(read);
  const active = filterable.filter((c) => appliedValue(c.filter!, sp.get(c.filter!.param))).length;

  const apply = (d: Record<string, string>) => {
    const [sort, dir] = d.sort ? d.sort.split(":") : [null, null];
    setOpen(false);
    nav({ sort, dir, ...Object.fromEntries(filterable.map((c) => [c.filter!.param, addressValue(c.filter!, d[c.filter!.param] ?? "")])) });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft(read());
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className={`h-11 ${className ?? ""}`}>
          <SlidersHorizontal aria-hidden />
          Filters{active ? ` (${active})` : ""}
        </Button>
      </DialogTrigger>
      <DialogContent title="Filters and sort" className="max-h-[85vh] overflow-y-auto">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            apply(draft);
          }}
          className="grid gap-5"
        >
          <SortSelect
            id="panel-sort"
            options={sorts}
            defaultLabel={defaultSortLabel}
            value={draft.sort ?? ""}
            onChange={(v) => setDraft({ ...draft, sort: v })}
          />
          {filterable.map((c) => (
            <fieldset key={c.key}>
              <legend className="mb-1.5 font-semibold">{c.label}</legend>
              <FilterEditor
                spec={c.filter!}
                label={c.label}
                prefix={c.label}
                value={draft[c.filter!.param] ?? ""}
                onChange={(v) => setDraft({ ...draft, [c.filter!.param]: v })}
              />
            </fieldset>
          ))}
          <div className="sticky -bottom-6 -mx-6 -mb-6 flex gap-2 border-t border-line bg-surface-2 px-6 py-4">
            <Button type="submit" className="h-11 flex-1">
              Show results
            </Button>
            <Button type="button" variant="ghost" className="h-11" onClick={() => apply({ sort: draft.sort ?? "" })}>
              Clear all
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
