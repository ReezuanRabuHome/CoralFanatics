"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { bulkProductsAction } from "@/modules/catalog/actions";

/**
 * The selection on the Products list: a tick per row, "Select all shown", and a bar that sticks to the bottom of
 * the screen while anything is ticked. The selection lives in a tiny shared store so the row ticks (rendered by the
 * server page) and the bar can see each other. The server re-checks every permission and rule; hiding an action
 * the person can't do is only a courtesy.
 */
const EMPTY: ReadonlySet<string> = new Set();
let selected: ReadonlySet<string> = EMPTY;
const listeners = new Set<() => void>();
function setSelected(next: ReadonlySet<string>) {
  selected = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const useSelected = () =>
  useSyncExternalStore(
    subscribe,
    () => selected,
    () => EMPTY,
  );

function toggle(id: string, on: boolean) {
  const next = new Set(selected);
  if (on) next.add(id);
  else next.delete(id);
  setSelected(next);
}

/** The tick for one row: a 44 px target around a 20 px box. */
export function SelectBox({ id, name }: { id: string; name: string }) {
  const sel = useSelected();
  return (
    <label className="grid size-11 cursor-pointer place-items-center">
      <input
        type="checkbox"
        checked={sel.has(id)}
        onChange={(e) => toggle(id, e.target.checked)}
        aria-label={`Select ${name}`}
        className="size-5 accent-[#EBC455]"
      />
    </label>
  );
}

/** Ticks or unticks every product shown (the page of results, not the whole catalogue). */
export function SelectAll({ ids }: { ids: string[] }) {
  const sel = useSelected();
  const all = ids.length > 0 && ids.every((i) => sel.has(i));
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 pr-3">
      <span className="grid size-11 place-items-center">
        <input
          type="checkbox"
          checked={all}
          onChange={(e) => setSelected(e.target.checked ? new Set([...sel, ...ids]) : new Set([...sel].filter((i) => !ids.includes(i))))}
          className="size-5 accent-[#EBC455]"
        />
      </span>
      Select all shown
    </label>
  );
}

type Action = "publish" | "unpublish" | "archive" | "restore" | "move" | "delete";
const DONE: Record<Exclude<Action, "move">, string> = {
  publish: "published",
  unpublish: "unpublished",
  archive: "archived",
  restore: "restored",
  delete: "deleted",
};
type Summary = { text: string; skipped: { id: string; name: string; reason: string }[] } | { error: string };

export function BulkBar({
  shown,
  can,
  categories,
}: {
  /** The rows on the page: id and status, so the bar only offers what applies and drops ticks for rows no longer shown. */
  shown: { id: string; status: "DRAFT" | "PUBLISHED" | "ARCHIVED" }[];
  can: { publish: boolean; archive: boolean; edit: boolean; delete: boolean };
  /** Where products can move to (anything outside Corals). */
  categories: { id: string; name: string; depth: number }[];
}) {
  const router = useRouter();
  const sel = useSelected();
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [target, setTarget] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);

  // Ticks for rows that are no longer shown (after a filter or an action) are dropped; leaving the page clears all.
  const key = shown.map((s) => s.id).join(",");
  useEffect(() => {
    const ids = new Set(shown.map((s) => s.id));
    if ([...selected].some((i) => !ids.has(i))) setSelected(new Set([...selected].filter((i) => ids.has(i))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `shown`
  }, [key]);
  useEffect(() => () => setSelected(EMPTY), []);

  const ready = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const chosen = shown.filter((s) => sel.has(s.id));
  const n = chosen.length;
  // Marks the list as interactive (like the product form), so journeys don't tick a box before React has taken over.
  const hydration = { "data-hydrates": "", "data-ready": ready ? "true" : undefined };
  if (n === 0 && !summary) return <span hidden {...hydration} />;
  const anyArchived = chosen.some((s) => s.status === "ARCHIVED");

  async function run(action: Action) {
    setConfirmDelete(false);
    setBusy(true);
    setSummary(null);
    let r: Awaited<ReturnType<typeof bulkProductsAction>>;
    try {
      r = await bulkProductsAction({ ids: chosen.map((s) => s.id), action, ...(action === "move" ? { categoryId: target } : {}) });
    } catch {
      setSummary({ error: "Something went wrong. Refresh the page and check which products changed." });
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      setSummary({ error: r.error });
      return;
    }
    const verb = action === "move" ? `moved to ${categories.find((c) => c.id === target)?.name ?? "the new category"}` : DONE[action];
    setSummary({ text: `${r.changed.length} ${r.changed.length === 1 ? "product" : "products"} ${verb}.`, skipped: r.skipped });
    setSelected(new Set([...selected].filter((i) => !r.changed.includes(i))));
    setMoving(false);
    router.refresh();
  }

  return (
    <div
      {...hydration}
      className="sticky bottom-[4.75rem] z-40 mt-4 max-h-[70vh] overflow-y-auto lg:bottom-3 rounded-[10px] border border-field bg-surface-2 p-3 shadow-lg"
      role="region"
      aria-label="Bulk actions"
    >
      {summary && (
        <div className="mb-3 flex items-start gap-2 text-[14px]" role="status">
          <div className="min-w-0 flex-1">
            {"error" in summary ? (
              <p className="text-fg">{summary.error}</p>
            ) : (
              <>
                <p className="font-semibold">{summary.text}</p>
                {summary.skipped.length > 0 && (
                  <>
                    <p className="mt-1 text-fg-2">{summary.skipped.length} skipped:</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      {summary.skipped.map((s) => (
                        <li key={s.id}>
                          {s.name}: {s.reason}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setSummary(null)}
            className="-m-2 grid size-11 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-surface-3"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}
      {n > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-2 font-semibold">{n} selected</p>
          {can.publish && (
            <>
              <Button variant="primary" size="md" className="h-11" disabled={busy} onClick={() => run("publish")}>
                Publish
              </Button>
              <Button variant="outline" className="h-11" disabled={busy} onClick={() => run("unpublish")}>
                Unpublish
              </Button>
            </>
          )}
          {can.archive && (
            <>
              <Button variant="outline" className="h-11" disabled={busy} onClick={() => run("archive")}>
                Archive
              </Button>
              {anyArchived && (
                <Button variant="outline" className="h-11" disabled={busy} onClick={() => run("restore")}>
                  Restore
                </Button>
              )}
            </>
          )}
          {can.delete && (
            <Button variant="danger" className="h-11" disabled={busy} onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
          {can.edit && !moving && (
            <Button variant="outline" className="h-11" disabled={busy} onClick={() => setMoving(true)}>
              Move to…
            </Button>
          )}
          {can.edit && moving && (
            <>
              <label className="sr-only" htmlFor="bulk-move-to">
                Move to category
              </label>
              <select
                id="bulk-move-to"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="h-11 min-w-0 max-w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none"
              >
                <option value="">Choose a category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {"  ".repeat(c.depth - 1)}
                    {c.name}
                  </option>
                ))}
              </select>
              <Button className="h-11" disabled={busy || !target} onClick={() => run("move")}>
                Move
              </Button>
            </>
          )}
          <Button variant="ghost" className="h-11" disabled={busy} onClick={() => setSelected(EMPTY)}>
            Clear selection
          </Button>
        </div>
      )}
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent
          title={`Delete ${n} ${n === 1 ? "product" : "products"}?`}
          description="Products that were ordered or are held stay, and you'll see which."
        >
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" className="h-11" disabled={busy} onClick={() => run("delete")}>
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
