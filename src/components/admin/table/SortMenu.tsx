"use client";

import { useSearchParams } from "next/navigation";
import { useParamsNav } from "./nav";
import type { SortOption } from "./types";

/** A Sort select (board view, and inside the phone panel). The empty value is the page's default order. */
export function SortSelect({
  options,
  defaultLabel,
  value,
  onChange,
  id = "sort-by",
}: {
  options: SortOption[];
  defaultLabel: string;
  value: string;
  onChange: (v: string) => void;
  id?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-[13px] whitespace-nowrap text-fg-2">
        Sort by
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 min-w-0 rounded-[6px] border border-field bg-surface-2 px-2 text-fg focus:border-focus focus:outline-none"
      >
        <option value="">{defaultLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function SortMenu({ options, defaultLabel }: { options: SortOption[]; defaultLabel: string }) {
  const sp = useSearchParams();
  const nav = useParamsNav();
  const value = sp.get("sort") ? `${sp.get("sort")}:${sp.get("dir") === "desc" ? "desc" : "asc"}` : "";
  return (
    <SortSelect
      options={options}
      defaultLabel={defaultLabel}
      value={value}
      onChange={(v) => {
        const [sort, dir] = v ? v.split(":") : [null, null];
        nav({ sort, dir });
      }}
    />
  );
}
