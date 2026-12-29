"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Description } from "@/components/admin/Description";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { archiveSpeciesAction, createSpeciesAction, deleteSpeciesAction, updateSpeciesAction } from "@/modules/catalog/actions";
import type { CategoryOption } from "./unique-category-options";
import { ACTION_FAILED } from "@/lib/action-failed";

export const CARE: { key: string; label: string; options: readonly string[] }[] = [
  { key: "lighting", label: "Lighting", options: ["Low", "Low–Medium", "Medium", "Medium–High", "High"] },
  { key: "flow", label: "Flow", options: ["Low", "Low–Medium", "Medium", "Medium–High", "High"] },
  { key: "placement", label: "Placement", options: ["Lower", "Middle", "Upper"] },
  { key: "difficulty", label: "Care level", options: ["Beginner", "Intermediate", "Expert"] },
  { key: "growth", label: "Growth", options: ["Slow", "Moderate", "Fast"] },
  { key: "temperament", label: "Temperament", options: ["Peaceful", "Semi-aggressive", "Aggressive"] },
];

export type SpeciesValues = {
  id: string;
  name: string;
  scientificName: string;
  categoryId: string;
  care: Record<string, string | boolean | undefined>;
  colourTags: string[];
  description: string;
  highlights: string[];
  status: string;
  deleteBlock?: string | null;
};

const selectClass = "h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none";
const lines = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Species editor. With onCreated it runs inline (e.g. from the new-coral flow) instead of navigating. */
export function SpeciesForm({
  categories,
  species,
  canArchive = false,
  canDelete = false,
  onCreated,
}: {
  categories: CategoryOption[];
  species?: SpeciesValues;
  canArchive?: boolean;
  canDelete?: boolean;
  onCreated?: (s: { id: string; name: string; categoryId: string; scientificName: string }) => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [description, setDescription] = useState(species?.description ?? "");
  // An existing species stays in its own top group (Corals, or Marine life); a new one may start in any.
  const currentTop = species ? categories.find((c) => c.id === species.categoryId)?.top : undefined;
  const choices = currentTop ? categories.filter((c) => c.top === currentTop) : categories;
  const groups = [...new Set(choices.map((c) => c.group))];

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Rendered in a dialog inside another form (new coral): React events cross portals, so stop here.
    e.stopPropagation();
    const f = new FormData(e.currentTarget);
    const care: Record<string, string | boolean> = {};
    for (const c of CARE) if (f.get(c.key)) care[c.key] = String(f.get(c.key));
    if (f.get("reefSafe")) care.reefSafe = f.get("reefSafe") === "yes";
    const input = {
      name: String(f.get("name")),
      scientificName: String(f.get("scientificName") ?? ""),
      categoryId: String(f.get("categoryId")),
      care,
      colourTags: lines(f.get("colourTags")),
      description,
      highlights: lines(f.get("highlights")),
    };
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      const r = species ? await updateSpeciesAction({ id: species.id, ...input }) : await createSpeciesAction(input);
      if (!r.ok) return setError(r.error);
      if (!species) {
        const id = (r as unknown as { id: string }).id;
        if (onCreated) return onCreated({ id, name: input.name, categoryId: input.categoryId, scientificName: input.scientificName });
        router.push(`/admin/species/${id}`);
        return;
      }
      setStatus("Saved.");
      router.refresh();
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form onSubmit={submit} className="mt-6 space-y-6">
        <div aria-live="polite" className="space-y-3">
          {error && <Alert>{error}</Alert>}
          {status && (
            <Alert tone="success" role="status">
              {status}
            </Alert>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="sp-name">Species name</Label>
            <Input id="sp-name" name="name" required maxLength={100} defaultValue={species?.name} placeholder="e.g. Fox Flame Acropora" />
          </div>
          <div>
            <Label htmlFor="sp-latin">Latin name (optional)</Label>
            <Input
              id="sp-latin"
              name="scientificName"
              maxLength={120}
              defaultValue={species?.scientificName}
              className="latin"
              placeholder="e.g. Acropora sp."
            />
          </div>
        </div>
        <div>
          <Label htmlFor="sp-cat">Category</Label>
          <select id="sp-cat" name="categoryId" required defaultValue={species?.categoryId ?? ""} className={selectClass}>
            <option value="" disabled>
              Choose a category
            </option>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {choices
                  .filter((c) => c.group === g)
                  .map((c) => (
                    <option key={c.id} value={c.id} disabled={!c.coded}>
                      {c.coded ? c.label : `${c.label} (give it an ID code first)`}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          <p className="mt-1.5 text-[13px] text-fg-2">
            Pieces of this species get their ID letters from this category (e.g. CF-SFT-…). A category you added yourself needs an ID code on the Categories
            page first.
          </p>
        </div>

        <fieldset>
          <legend className="mb-2 text-[15px] font-semibold">Care</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            {CARE.map((c) => (
              <div key={c.key}>
                <Label htmlFor={`sp-${c.key}`}>{c.label}</Label>
                <select id={`sp-${c.key}`} name={c.key} defaultValue={String(species?.care[c.key] ?? "")} className={selectClass}>
                  <option value="">Not set</option>
                  {c.options.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </div>
            ))}
            <div>
              <Label htmlFor="sp-reef">Reef safe</Label>
              <select
                id="sp-reef"
                name="reefSafe"
                defaultValue={species?.care.reefSafe === undefined ? "" : species.care.reefSafe ? "yes" : "no"}
                className={selectClass}
              >
                <option value="">Not set</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </div>
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="sp-colours">Colours (comma-separated)</Label>
            <Input id="sp-colours" name="colourTags" defaultValue={species?.colourTags.join(", ")} placeholder="e.g. Green, Purple" />
          </div>
          <div>
            <Label htmlFor="sp-highlights">Highlights (one per line or comma-separated)</Label>
            <Input id="sp-highlights" name="highlights" defaultValue={species?.highlights.join(", ")} placeholder="e.g. Grown in house" />
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <Label htmlFor="sp-desc">Description</Label>
            <textarea
              id="sp-desc"
              rows={8}
              maxLength={5000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
              aria-describedby="sp-desc-help"
            />
            <p id="sp-desc-help" className="mt-1.5 text-[13px] text-fg-2">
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

        <div className="flex flex-wrap gap-3">
          <Button type="submit" size="lg" disabled={busy}>
            {busy ? "Saving…" : species ? "Save species" : "Create species"}
          </Button>
          {species && canArchive && species.status !== "ARCHIVED" && (
            <Button
              type="button"
              variant="danger"
              size="lg"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await archiveSpeciesAction({ id: species.id });
                  if (!r.ok) setError(r.error);
                  else {
                    setStatus("Archived.");
                    router.refresh();
                  }
                } catch {
                  setError(ACTION_FAILED);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Archive species
            </Button>
          )}
        </div>
      </form>
      {species && canDelete && (
        <Card className="mt-8">
          <CardHeader>
            <CardTitle>Danger</CardTitle>
          </CardHeader>
          <div className="space-y-3 px-5 py-4">
            {species.deleteBlock ? (
              <p className="text-fg-2">{species.deleteBlock}</p>
            ) : (
              <Button type="button" variant="danger" size="lg" disabled={busy} onClick={() => (setError(undefined), setConfirmDelete(true))}>
                Delete species
              </Button>
            )}
          </div>
        </Card>
      )}
      {species && (
        <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <DialogContent title={`Delete ${species.name}?`} description="The species and its photos go for good. This can't be undone.">
            {error && <Alert className="mb-3">{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="h-11" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                className="h-11"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(undefined);
                  try {
                    const r = await deleteSpeciesAction({ id: species.id });
                    if (!r.ok) setError(r.error);
                    else router.push("/admin/species");
                  } catch {
                    setError(ACTION_FAILED);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Delete species
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
