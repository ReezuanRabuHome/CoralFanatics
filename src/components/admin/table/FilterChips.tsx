"use client";

import { X } from "lucide-react";
import { useParamsNav } from "./nav";

/** The filters in use, in plain words, each removable, plus Clear all. */
/** `none`: the value to write instead of removing the param (see FilterSpec). */
export function FilterChips({ chips }: { chips: { param: string; text: string; label: string; none?: string }[] }) {
  const nav = useParamsNav();
  if (!chips.length) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Filters in use">
      {chips.map((c) => (
        <span key={c.param} className="inline-flex min-h-9 items-center gap-1 rounded-full border border-field bg-surface-2 py-1 pr-0 pl-3 text-[13px]">
          {c.text}
          <button
            type="button"
            aria-label={`Remove ${c.label} filter`}
            onClick={() => nav({ [c.param]: c.none ?? null })}
            className="-my-1.5 grid size-11 place-items-center rounded-full text-fg-2 hover:bg-surface-3 hover:text-fg"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={() => nav(Object.fromEntries(chips.map((c) => [c.param, c.none ?? null])))}
        className="min-h-11 px-2 text-[13px] text-fg-2 underline hover:text-fg"
      >
        Clear all
      </button>
    </div>
  );
}
