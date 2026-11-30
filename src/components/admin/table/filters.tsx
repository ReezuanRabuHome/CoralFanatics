"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import type { TickOption } from "./types";

/**
 * Filter editors. Each is controlled: `value` is the param's address string and `onChange` reports the
 * new one ("" clears it). The container (a column menu or the phone panel) applies the change.
 */
const field = "h-11 w-full rounded-[6px] border border-field bg-surface px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none";

export function TextFilter({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] text-fg-2">{label}</span>
      <input className={field} value={value} onChange={(e) => onChange(e.target.value)} maxLength={40} />
    </label>
  );
}

export function RangeFilter({
  unit,
  prefix,
  value,
  onChange,
}: {
  unit: "money" | "int" | "day";
  prefix?: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [from = "", to = ""] = value.split("~");
  const set = (f: string, t: string) => onChange(f || t ? `${f}~${t}` : "");
  const suffix = unit === "money" ? " (S$)" : "";
  const label = (side: "From" | "To") => (prefix ? `${prefix} ${side.toLowerCase()}${suffix}` : `${side}${suffix}`);
  const input = (side: "From" | "To", v: string, change: (x: string) => void) => (
    <label className="block min-w-0 flex-1">
      <span className="mb-1 block text-[13px] text-fg-2">{label(side)}</span>
      <input
        className={field}
        type={unit === "day" ? "date" : "number"}
        inputMode={unit === "money" ? "decimal" : unit === "int" ? "numeric" : undefined}
        min={unit === "day" ? undefined : 0}
        step={unit === "money" ? "0.01" : unit === "int" ? "1" : undefined}
        value={v}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
  return (
    <div className="flex gap-2">
      {input("From", from, (f) => set(f, to))}
      {input("To", to, (t) => set(from, t))}
    </div>
  );
}

/** The ids under an option in a depth-ordered tree list (its descendants). */
function descendants(options: TickOption[], value: string): string[] {
  const i = options.findIndex((o) => o.value === value);
  const d = options[i]?.depth ?? 0;
  const out: string[] = [];
  for (let j = i + 1; j < options.length && (options[j]!.depth ?? 0) > d; j++) out.push(options[j]!.value);
  return out;
}
function ancestors(options: TickOption[], value: string): string[] {
  const i = options.findIndex((o) => o.value === value);
  let d = options[i]?.depth ?? 0;
  const out: string[] = [];
  for (let j = i - 1; j >= 0 && d > 0; j--) {
    const dj = options[j]!.depth ?? 0;
    if (dj < d) {
      out.push(options[j]!.value);
      d = dj;
    }
  }
  return out;
}

/**
 * Ticks, optionally a tree (options in tree order with `depth`). Ticking a parent ticks everything under it;
 * the address keeps only the top-most ticked ids, since the server includes sub-categories itself.
 */
export function TickFilter({
  options,
  searchable,
  value,
  onChange,
}: {
  options: TickOption[];
  searchable?: boolean;
  value: string;
  onChange: (v: string) => void;
}) {
  const [q, setQ] = useState("");
  const chosen = new Set(value ? value.split(",") : []);
  for (const v of [...chosen]) descendants(options, v).forEach((d) => chosen.add(d));
  const toggle = (v: string, on: boolean) => {
    const next = new Set(chosen);
    const below = descendants(options, v);
    if (on) [v, ...below].forEach((x) => next.add(x));
    else [v, ...below, ...ancestors(options, v)].forEach((x) => next.delete(x));
    // Keep only ids whose parent isn't ticked too.
    const top = options.filter((o) => next.has(o.value) && !ancestors(options, o.value).some((a) => next.has(a))).map((o) => o.value);
    onChange(top.join(","));
  };
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : options;
  return (
    <div>
      {searchable && (
        <label className="relative mb-2 block">
          <span className="sr-only">Find</span>
          <Search className="absolute top-3.5 left-3 size-4 text-fg-3" aria-hidden />
          <input className={`${field} pl-9`} placeholder="Find" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      <ul className="max-h-64 overflow-y-auto">
        {shown.map((o) => (
          <li key={o.value}>
            <label
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[6px] px-2 hover:bg-surface-3"
              style={{ paddingLeft: 8 + (q ? 0 : (o.depth ?? 0) * 20) }}
            >
              <input
                type="checkbox"
                className="size-5 accent-[var(--color-accent)]"
                checked={chosen.has(o.value)}
                onChange={(e) => toggle(o.value, e.target.checked)}
              />
              <span>{o.label}</span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-3 text-fg-2">Nothing matches.</li>}
      </ul>
    </div>
  );
}

export function FilterEditor({
  spec,
  label,
  prefix,
  value,
  onChange,
}: {
  spec: import("./types").FilterSpec;
  label: string;
  prefix?: string;
  value: string;
  onChange: (v: string) => void;
}) {
  if (spec.kind === "text") return <TextFilter label={prefix ? `${label} contains` : "Contains"} value={value} onChange={onChange} />;
  if (spec.kind === "range") return <RangeFilter unit={spec.unit} prefix={prefix} value={value} onChange={onChange} />;
  return <TickFilter options={spec.options} searchable={spec.searchable} value={value} onChange={onChange} />;
}
