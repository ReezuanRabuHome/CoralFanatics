"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Popover } from "radix-ui";
import { ArrowDown, ArrowUp, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { FilterEditor } from "./filters";
import { useParamsNav } from "./nav";
import { addressValue, appliedValue, sortWords, type TableColumn } from "./types";

/**
 * Excel-style header menu: sort both ways plus the column's filter. Also used without sorting as a
 * stand-alone filter button (the Category control). Applying navigates; the server does the rest.
 */
export function ColumnMenu({ column, trigger = "header", count }: { column: TableColumn; trigger?: "header" | "button"; count?: number }) {
  const sp = useSearchParams();
  const nav = useParamsNav();
  const [open, setOpen] = useState(false);
  const spec = column.filter;
  const applied = spec ? appliedValue(spec, sp.get(spec.param)) : "";
  const [draft, setDraft] = useState(applied);
  const sorted = column.sort && sp.get("sort") === column.sort ? (sp.get("dir") === "desc" ? "desc" : "asc") : null;
  const words = sortWords(column);
  const filtered = applied !== "";
  const name = [column.label, sorted && `sorted ${words[sorted]}`, filtered && "filtered"].filter(Boolean).join(", ");

  const sortBy = (dir: "asc" | "desc") => {
    setOpen(false);
    nav({ sort: column.sort!, dir });
  };
  const apply = (v: string) => {
    setOpen(false);
    nav({ [spec!.param]: addressValue(spec!, v) });
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft(applied);
      }}
    >
      <Popover.Trigger asChild>
        {trigger === "header" ? (
          <button
            type="button"
            aria-label={name}
            className="-mx-2 inline-flex h-9 items-center gap-1 rounded-[6px] px-2 font-medium text-fg-2 hover:bg-surface-3 hover:text-fg"
          >
            {column.label}
            {sorted === "asc" && <ArrowUp className="size-3.5 text-fg" aria-hidden />}
            {sorted === "desc" && <ArrowDown className="size-3.5 text-fg" aria-hidden />}
            {filtered && <span className="size-1.5 rounded-full bg-gold-text" aria-hidden />}
            <ChevronDown className="size-3.5" aria-hidden />
          </button>
        ) : (
          <Button variant="outline" className="h-11" aria-label={`Filter by ${column.label.toLowerCase()}${count ? `, ${count} chosen` : ""}`}>
            {column.label}
            {count ? <span className="tabular rounded-full bg-surface-3 px-1.5 text-xs">{count}</span> : null}
            <ChevronDown aria-hidden />
          </Button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <div className="surface-actinic">
          <Popover.Content
            align="start"
            sideOffset={6}
            collisionPadding={16}
            className="z-[80] w-[min(320px,calc(100vw-2rem))] rounded-[10px] border border-line bg-surface-2 p-3 text-[14px] text-fg shadow-2xl focus:outline-none"
          >
            {column.sort && (
              <div className="mb-3 grid gap-1 border-b border-line pb-3">
                {(["asc", "desc"] as const).map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() => sortBy(dir)}
                    className={cn("flex min-h-11 items-center gap-2 rounded-[6px] px-2 text-left hover:bg-surface-3", sorted === dir && "text-gold-text")}
                  >
                    {dir === "asc" ? <ArrowUp className="size-4" aria-hidden /> : <ArrowDown className="size-4" aria-hidden />}
                    Sort {words[dir]}
                  </button>
                ))}
              </div>
            )}
            {column.filter && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  apply(draft);
                }}
              >
                <FilterEditor spec={column.filter} label={column.label} value={draft} onChange={setDraft} />
                <div className="mt-3 flex gap-2">
                  <Button type="submit" className="h-11 flex-1">
                    Apply
                  </Button>
                  <Button type="button" variant="ghost" className="h-11" disabled={!filtered && !draft} onClick={() => apply("")}>
                    Clear
                  </Button>
                </div>
              </form>
            )}
          </Popover.Content>
        </div>
      </Popover.Portal>
    </Popover.Root>
  );
}
