"use client";

import { Plus, X } from "lucide-react";
import { Description } from "@/components/admin/Description";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CARE } from "../species/SpeciesForm";

export type Care = Record<string, string | boolean | undefined>;
export type Spec = { label: string; value: string };

const selectClass = "h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none disabled:opacity-50";
const areaClass = "w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none";

/** Care levels for fish and inverts: the same fields as a coral species. */
export function CareFields({ care, onChange }: { care: Care; onChange: (care: Care) => void }) {
  const set = (key: string, value: string | boolean | undefined) => onChange({ ...care, [key]: value });
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {CARE.map((c) => (
        <div key={c.key}>
          <Label htmlFor={`care-${c.key}`}>{c.label}</Label>
          <select id={`care-${c.key}`} value={String(care[c.key] ?? "")} onChange={(e) => set(c.key, e.target.value || undefined)} className={selectClass}>
            <option value="">Not set</option>
            {c.options.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </div>
      ))}
      <div>
        <Label htmlFor="care-reef">Reef safe</Label>
        <select
          id="care-reef"
          value={care.reefSafe === undefined ? "" : care.reefSafe ? "yes" : "no"}
          onChange={(e) => set("reefSafe", e.target.value === "" ? undefined : e.target.value === "yes")}
          className={selectClass}
        >
          <option value="">Not set</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </div>
    </div>
  );
}

export function DescriptionFields({
  description,
  highlights,
  specs,
  onDescription,
  onHighlights,
  onSpecs,
}: {
  description: string;
  highlights: string;
  specs: Spec[];
  onDescription: (v: string) => void;
  onHighlights: (v: string) => void;
  onSpecs: (v: Spec[]) => void;
}) {
  const setSpec = (i: number, patch: Partial<Spec>) => onSpecs(specs.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <Label htmlFor="p-desc">Description</Label>
          <textarea
            id="p-desc"
            rows={8}
            maxLength={5000}
            value={description}
            onChange={(e) => onDescription(e.target.value)}
            className={areaClass}
            aria-describedby="p-desc-help"
          />
          <p id="p-desc-help" className="mt-1.5 text-[13px] text-fg-2">
            Blank line for a new paragraph, “- ” for a list, **bold**, [link text](https://…).
          </p>
        </div>
        <div>
          <p className="mb-1.5 text-[14px] font-medium">Preview</p>
          <div className="min-h-[12rem] rounded-[6px] border border-line bg-surface-2 p-3 text-[15px]">
            <Description text={description} />
          </div>
        </div>
      </div>
      <div>
        <Label htmlFor="p-highlights">Highlights (one per line, up to 6)</Label>
        <textarea
          id="p-highlights"
          rows={4}
          value={highlights}
          onChange={(e) => onHighlights(e.target.value)}
          className={areaClass}
          placeholder="e.g. Tank-raised"
        />
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[14px] font-medium">Specifications</legend>
        {specs.length === 0 && <p className="mb-2 text-[13px] text-fg-2">Details like size, tank minimum or diet. Each has a label and a value.</p>}
        <div className="space-y-2">
          {specs.map((s, i) => (
            <div key={i} className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Label htmlFor={`spec-label-${i}`} className="text-[13px]">
                  Detail {i + 1} label
                </Label>
                <Input
                  id={`spec-label-${i}`}
                  value={s.label}
                  maxLength={40}
                  placeholder="e.g. Tank minimum"
                  onChange={(e) => setSpec(i, { label: e.target.value })}
                />
              </div>
              <div className="min-w-0 flex-1">
                <Label htmlFor={`spec-value-${i}`} className="text-[13px]">
                  Detail {i + 1} value
                </Label>
                <Input id={`spec-value-${i}`} value={s.value} maxLength={120} placeholder="e.g. 75 L" onChange={(e) => setSpec(i, { value: e.target.value })} />
              </div>
              <Button
                type="button"
                variant="ghost"
                className="size-11 shrink-0 px-0"
                aria-label={`Remove detail ${i + 1}`}
                onClick={() => onSpecs(specs.filter((_, j) => j !== i))}
              >
                <X aria-hidden />
              </Button>
            </div>
          ))}
        </div>
        <Button
          type="button"
          variant="outline"
          className="mt-3 h-11"
          disabled={specs.length >= 20}
          onClick={() => onSpecs([...specs, { label: "", value: "" }])}
        >
          <Plus aria-hidden />
          Add detail
        </Button>
      </fieldset>
    </div>
  );
}
