"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { ChevronLeft, Plus } from "lucide-react";
import { PhotoPicker } from "@/components/admin/PhotoPicker";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseDollars } from "@/lib/money";
import { createSpeciesAction } from "@/modules/catalog/actions";
import { createCoralAction } from "@/modules/livestock/actions";
import { missingNote, type InboxPick } from "@/modules/media/inbox-rules";
import type { CategoryOption } from "../../species/unique-category-options";
import { ACTION_FAILED } from "@/lib/action-failed";

type SpeciesOption = { id: string; name: string; scientificName: string | null; categoryPath: string };

/** The category the last quick-added species went in, on this device: the likeliest one for the next. */
const LAST_CATEGORY = "cf.newSpeciesCategory";
function lastCategory(): string | null {
  try {
    return localStorage.getItem(LAST_CATEGORY);
  } catch {
    return null;
  }
}
function rememberCategory(id: string) {
  try {
    localStorage.setItem(LAST_CATEGORY, id);
  } catch {
    // Private browsing or storage off: the next one starts at the first category instead.
  }
}

/** Phone- and iPad-first: photos → species → price → save as draft or publish. */
export function NewCoralFlow({
  species: initial,
  categories,
  canPublish,
  outlets,
  defaultOutletId,
  inbox,
}: {
  species: SpeciesOption[];
  categories: CategoryOption[];
  canPublish: boolean;
  /** The open outlets; the piece is saved at the one chosen. */
  outlets: { id: string; name: string }[];
  /** The outlet this person last used, else the first open one. */
  defaultOutletId: string;
  /** Opened from the Photo inbox: its photos start in place, and Save and next goes back there. */
  inbox?: InboxPick;
}) {
  const router = useRouter();
  const [species, setSpecies] = useState(initial);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<SpeciesOption>();
  const [open, setOpen] = useState(false);
  /** The name being added as a new species, with the category chosen for it. */
  const [adding, setAdding] = useState<{ name: string; categoryId: string }>();
  const [addingBusy, setAddingBusy] = useState(false);
  const [uploads, setUploads] = useState<{ ids: string[]; busy: boolean }>({ ids: [], busy: false });
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const onPhotos = useCallback((ids: string[], busy: boolean) => setUploads({ ids, busy }), []);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (q ? species.filter((s) => `${s.name} ${s.scientificName ?? ""}`.toLowerCase().includes(q)) : species).slice(0, 8);
  }, [query, species]);
  const typed = query.trim();
  const exact = species.some((s) => s.name.toLowerCase() === typed.toLowerCase());
  const coded = categories.filter((c) => c.coded);

  function startAdding() {
    const last = lastCategory();
    setAdding({ name: typed, categoryId: coded.some((c) => c.id === last) ? last! : (coded[0]?.id ?? "") });
    setOpen(false);
    setError(undefined);
  }

  async function addSpecies() {
    if (!adding) return;
    if (!adding.categoryId) return setError("Choose a category for the new species.");
    setAddingBusy(true);
    setError(undefined);
    try {
      const r = await createSpeciesAction({ name: adding.name, categoryId: adding.categoryId });
      if (!r.ok) return setError(r.error);
      const { id } = r as unknown as { id: string };
      const option = { id, name: adding.name, scientificName: null, categoryPath: categories.find((c) => c.id === adding.categoryId)?.label ?? "" };
      rememberCategory(adding.categoryId);
      setSpecies((list) => [option, ...list]);
      setChosen(option);
      setQuery(option.name);
      setAdding(undefined);
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setAddingBusy(false);
    }
  }

  async function save(e: React.FormEvent<HTMLFormElement>, publish: boolean, next: boolean) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const priceCents = parseDollars(String(f.get("price") ?? ""));
    if (!chosen) return setError("Choose a species.");
    if (priceCents === null) return setError("Enter the price in dollars, e.g. 85 or 85.50.");
    setSaving(true);
    setError(undefined);
    try {
      const r = await createCoralAction({
        speciesId: chosen.id,
        outletId: String(f.get("outletId") ?? defaultOutletId),
        priceCents,
        sizeNote: String(f.get("size") ?? ""),
        notes: String(f.get("notes") ?? ""),
        uploadIds: uploads.ids,
        publish,
      });
      if (!r.ok) {
        setSaving(false);
        return setError(r.error);
      }
      const savedCode = (r as unknown as { code: string }).code;
      router.push(next ? `/admin/inbox?saved=${savedCode}` : `/admin/livestock/${savedCode}`);
    } catch {
      setSaving(false);
      setError(ACTION_FAILED);
    }
  }

  const submitter = (e: React.FormEvent<HTMLFormElement>) => ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;

  const marine = chosen ? categories.some((c) => c.top === "marine-life" && c.group === chosen.categoryPath.split(" › ")[0]) : false;
  return (
    <>
      {inbox && (
        <Link href="/admin/inbox" className="inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
          <ChevronLeft className="size-4" aria-hidden />
          Photo inbox
        </Link>
      )}
      <h1 className="font-heading text-[30px] leading-tight font-medium">{marine ? "New piece" : "New coral"}</h1>
      <p className="mt-1 text-fg-2">Photos, species and price. The ID is given when you save.</p>
      <form
        onSubmit={(e) => {
          const v = submitter(e);
          return save(e, v === "publish", v === "next");
        }}
        className="mt-6 space-y-6"
        noValidate
      >
        {error && <Alert>{error}</Alert>}
        {inbox && inbox.missing > 0 && <Alert tone="info">{missingNote(inbox.missing)}</Alert>}

        <Card className="p-4 sm:p-5">
          <h2 className="mb-3 text-[16px] font-semibold">1. Photos</h2>
          <PhotoPicker max={8} onChange={onPhotos} initial={inbox?.photos} />
        </Card>

        <Card className="p-4 sm:p-5">
          <h2 className="mb-3 text-[16px] font-semibold">2. Species</h2>
          <div className="relative">
            <Label htmlFor="species-search">Species</Label>
            <Input
              id="species-search"
              role="combobox"
              aria-expanded={open}
              aria-controls="species-list"
              aria-autocomplete="list"
              autoComplete="off"
              placeholder="Search, e.g. fox flame"
              value={chosen && !open ? chosen.name : query}
              onFocus={() => setOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setChosen(undefined);
                setAdding(undefined);
                setOpen(true);
              }}
            />
            {open && (
              <ul
                id="species-list"
                role="listbox"
                className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-[6px] border border-field bg-surface-2 shadow-xl"
              >
                {matches.map((s) => (
                  <li
                    key={s.id}
                    role="option"
                    aria-selected={chosen?.id === s.id}
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setChosen(s);
                      setQuery(s.name);
                      setOpen(false);
                    }}
                    className="cursor-pointer px-3 py-2.5 hover:bg-surface-3"
                  >
                    <span className="font-semibold">{s.name}</span>
                    <span className="ml-2 text-[13px] text-fg-2">{s.categoryPath}</span>
                  </li>
                ))}
                {typed && !exact && (
                  <li
                    role="option"
                    aria-selected={false}
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={startAdding}
                    className="flex cursor-pointer items-center gap-2 border-t border-line px-3 py-2.5 font-semibold hover:bg-surface-3"
                  >
                    <Plus className="size-4" aria-hidden />
                    Add &ldquo;{typed}&rdquo; as a new species
                  </li>
                )}
                {matches.length === 0 && !typed && <li className="px-3 py-2.5 text-fg-2">No species yet. Type a name to add one.</li>}
              </ul>
            )}
          </div>
          {chosen && <p className="mt-2 text-[13px] text-fg-2">{chosen.categoryPath}: the ID will start with that category&apos;s letters.</p>}
          {adding && (
            <div className="mt-3 rounded-[6px] border border-field p-3" role="group" aria-label="New species">
              <p className="font-semibold">New species: {adding.name}</p>
              <Label htmlFor="new-species-category" className="mt-3">
                Category
              </Label>
              <select
                id="new-species-category"
                value={adding.categoryId}
                onChange={(e) => setAdding({ ...adding, categoryId: e.target.value })}
                className="h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-[15px] text-fg focus:border-focus focus:outline-none"
              >
                {[...new Set(categories.map((c) => c.group))].map((g) => (
                  <optgroup key={g} label={g}>
                    {categories
                      .filter((c) => c.group === g)
                      .map((c) => (
                        <option key={c.id} value={c.id} disabled={!c.coded}>
                          {c.coded ? c.label : `${c.label} (needs an ID code first)`}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
              <p className="mt-1.5 text-[13px] text-fg-2">Care details and a description can be added later on the Species page.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={addingBusy} onClick={addSpecies}>
                  Add species
                </Button>
                <Button type="button" variant="outline" size="sm" disabled={addingBusy} onClick={() => setAdding(undefined)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </Card>

        <Card className="space-y-4 p-4 sm:p-5">
          <h2 className="text-[16px] font-semibold">3. Price and details</h2>
          <div>
            <Label htmlFor="outletId">Outlet</Label>
            <select
              id="outletId"
              name="outletId"
              defaultValue={defaultOutletId}
              aria-describedby="outlet-hint"
              className="h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-[15px] text-fg focus:border-focus focus:outline-none"
            >
              {outlets.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <p id="outlet-hint" className="mt-1.5 text-[13px] text-fg-2">
              Where the piece is. Shoppers see it.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="price">Price (S$)</Label>
              <Input id="price" name="price" inputMode="decimal" required placeholder="85.00" className="tabular" />
            </div>
            <div>
              <Label htmlFor="size">Approximate size (optional)</Label>
              <Input id="size" name="size" maxLength={40} placeholder="e.g. 3 cm" />
            </div>
          </div>
          <div>
            <Label htmlFor="notes">Notes for this piece (optional)</Label>
            <Input id="notes" aria-describedby="notes-hint" name="notes" maxLength={500} placeholder="e.g. Two growth tips, green base" />
            <p id="notes-hint" className="mt-1.5 text-[13px] text-fg-2">
              Shown on the shop.
            </p>
          </div>
        </Card>

        <div className="flex flex-wrap items-center gap-3">
          {inbox && (
            <Button type="submit" value="next" size="lg" disabled={saving || uploads.busy}>
              Save and next
            </Button>
          )}
          <Button type="submit" value="draft" variant="outline" size="lg" disabled={saving || uploads.busy}>
            Save as draft
          </Button>
          {canPublish && (
            <Button
              type="submit"
              value="publish"
              variant={inbox ? "outline" : "primary"}
              size="lg"
              disabled={saving || uploads.busy || uploads.ids.length === 0}
            >
              Publish now
            </Button>
          )}
          <p className="text-[13px] text-fg-2">
            {inbox && !uploads.busy ? "Save and next saves a draft and goes back to the photo inbox. " : ""}
            {uploads.busy
              ? "Waiting for photos to finish uploading…"
              : !canPublish
                ? "Save it as a draft. The Owner puts new corals on sale."
                : uploads.ids.length === 0
                  ? "Publishing needs at least one photo."
                  : ""}
          </p>
        </div>
      </form>
    </>
  );
}
