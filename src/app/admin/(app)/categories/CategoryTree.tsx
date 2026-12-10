"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { cn } from "@/lib/cn";
import type { CategoryNode } from "@/modules/catalog/categories";
import {
  createCategoryAction,
  deleteCategoryAction,
  moveCategoryAction,
  renameCategoryAction,
  setCategoryCodeAction,
  setCategoryHiddenAction,
} from "@/modules/catalog/actions";

type Edit =
  | { kind: "add"; parent: CategoryNode; coral: boolean }
  | { kind: "rename"; node: CategoryNode }
  | { kind: "code"; node: CategoryNode }
  | { kind: "delete"; node: CategoryNode };

/** Suggested in the code field's placeholder for the two marine categories that can take a code. */
const SUGGESTED_CODE: Record<string, string> = { fish: "FSH", invertebrates: "INV" };
const codeHelp = "Three capital letters, used in IDs such as CF-SFT-0007. It locks once a piece uses it.";

export function CategoryTree({ groups, canDelete }: { groups: CategoryNode[]; canDelete: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [edit, setEdit] = useState<Edit>();

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, done: string, after?: () => void) {
    setError(undefined);
    setStatus(undefined);
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) setError(r.error);
        else {
          setStatus(done);
          after?.();
        }
      } catch {
        setError(ACTION_FAILED);
      }
      router.refresh();
    });
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!edit) return;
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") ?? "");
    const code = String(form.get("code") ?? "").toUpperCase();
    const close = () => setEdit(undefined);
    if (edit.kind === "add") run(() => createCategoryAction({ parentId: edit.parent.id, name, ...(edit.coral ? { code } : {}) }), `Added ${name}.`, close);
    if (edit.kind === "rename") run(() => renameCategoryAction({ id: edit.node.id, name }), "Renamed.", close);
    if (edit.kind === "code") run(() => setCategoryCodeAction({ id: edit.node.id, code }), "Code saved.", close);
  }

  const toggleHidden = (node: CategoryNode) =>
    run(() => setCategoryHiddenAction({ id: node.id, hidden: node.status !== "HIDDEN" }), node.status === "HIDDEN" ? "Shown." : "Hidden.");

  const HideButton = ({ node }: { node: CategoryNode }) => (
    <Button
      variant="ghost"
      size="sm"
      aria-label={node.status === "HIDDEN" ? `Show ${node.name}` : `Hide ${node.name}`}
      disabled={pending}
      onClick={() => toggleHidden(node)}
    >
      {node.status === "HIDDEN" ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
    </Button>
  );

  const Row = ({
    node,
    siblings,
    index,
    coralGroup,
    codeGroup,
  }: {
    node: CategoryNode;
    siblings: number;
    index: number;
    coralGroup: boolean;
    codeGroup: boolean;
  }) => (
    <li>
      <div
        className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3", node.depth === 2 && "pl-8", node.depth === 3 && "pl-14")}
      >
        <div className="min-w-0 flex-1">
          <p className={cn("font-semibold", node.status === "HIDDEN" && "text-fg-3")}>
            {node.name}
            {node.status === "HIDDEN" && <span className="ml-2 text-[12px] font-normal">(hidden)</span>}
          </p>
          <p className="text-[12px] text-fg-2">
            {node.specimenCount > 0
              ? `${node.specimenCount} ${coralGroup ? (node.specimenCount === 1 ? "coral" : "corals") : node.specimenCount === 1 ? "unique piece" : "unique pieces"}`
              : node.productCount > 0
                ? `${node.productCount} ${node.productCount === 1 ? "product" : "products"}`
                : "Empty"}
          </p>
        </div>
        {node.specimenCode && (
          <span
            className="t-id inline-flex items-center gap-1 rounded-[6px] border border-line bg-surface-3 px-2 py-1 text-[12px] text-fg"
            title={node.codeLocked ? "Locked: pieces use this code" : "ID code"}
          >
            {node.codeLocked && <Lock className="size-3" aria-label="Locked" />}
            {node.specimenCode}
          </span>
        )}
        <div className="flex flex-wrap gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Move ${node.name} up`}
            disabled={pending || index === 0}
            onClick={() => run(() => moveCategoryAction({ id: node.id, direction: "up" }), "Moved.")}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Move ${node.name} down`}
            disabled={pending || index === siblings - 1}
            onClick={() => run(() => moveCategoryAction({ id: node.id, direction: "down" }), "Moved.")}
          >
            <ArrowDown aria-hidden />
          </Button>
          <Button variant="outline" size="sm" disabled={pending} onClick={() => setEdit({ kind: "rename", node })}>
            <Pencil aria-hidden />
            Rename
          </Button>
          {codeGroup && node.depth === 2 && !node.codeLocked && (
            <Button
              variant="outline"
              size="sm"
              aria-label={`${node.specimenCode ? "Change ID code for" : "Add ID code for"} ${node.name}`}
              disabled={pending}
              onClick={() => setEdit({ kind: "code", node })}
            >
              {node.specimenCode ? "Code" : "Add ID code"}
            </Button>
          )}
          {node.depth < 3 && (
            <Button variant="outline" size="sm" disabled={pending} onClick={() => setEdit({ kind: "add", parent: node, coral: false })}>
              <Plus aria-hidden />
              Sub-category
            </Button>
          )}
          <HideButton node={node} />
          {canDelete && !node.isGroup && (
            <Button variant="ghost" size="sm" aria-label={`Delete ${node.name}`} disabled={pending} onClick={() => setEdit({ kind: "delete", node })}>
              <Trash2 aria-hidden />
            </Button>
          )}
        </div>
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((c, i) => (
            <Row key={c.id} node={c} siblings={node.children.length} index={i} coralGroup={coralGroup} codeGroup={codeGroup} />
          ))}
        </ul>
      )}
    </li>
  );

  return (
    <>
      <div className="mt-5 space-y-3" aria-live="polite">
        {error && <Alert>{error}</Alert>}
        {status && (
          <Alert tone="success" role="status">
            {status}
          </Alert>
        )}
      </div>
      {groups.map((g) => (
        <Card key={g.id} className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-3">
            <h2 className={cn("font-heading text-[20px] font-medium", g.status === "HIDDEN" && "text-fg-3")}>
              {g.name}
              {g.status === "HIDDEN" && <span className="ml-2 text-[12px] font-normal">(hidden)</span>}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="sm" disabled={pending} onClick={() => setEdit({ kind: "rename", node: g })}>
                <Pencil aria-hidden />
                Rename
              </Button>
              <HideButton node={g} />
              <Button size="sm" disabled={pending} onClick={() => setEdit({ kind: "add", parent: g, coral: g.slug === "corals" })}>
                <Plus aria-hidden />
                {g.slug === "corals" ? "Coral category" : "Category"}
              </Button>
            </div>
          </div>
          <ul>
            {g.children.map((c, i) => (
              <Row
                key={c.id}
                node={c}
                siblings={g.children.length}
                index={i}
                coralGroup={g.slug === "corals"}
                codeGroup={g.slug === "corals" || g.slug === "marine-life"}
              />
            ))}
          </ul>
        </Card>
      ))}

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(undefined)}>
        {edit?.kind === "delete" && (
          <DialogContent
            title={`Delete ${edit.node.name}?`}
            description={edit.node.deleteBlock ? undefined : "It comes off the Categories list for good. Nothing else is removed."}
          >
            <div className="space-y-4">
              {error && <Alert>{error}</Alert>}
              {edit.node.deleteBlock ? (
                <>
                  <p className="text-[13px] text-fg-2">{edit.node.deleteBlock}</p>
                  <DialogClose asChild>
                    <Button variant="outline" className="w-full">
                      Close
                    </Button>
                  </DialogClose>
                </>
              ) : (
                <Button
                  variant="danger"
                  className="w-full"
                  disabled={pending}
                  onClick={() =>
                    run(
                      () => deleteCategoryAction({ id: edit.node.id }),
                      `Deleted ${edit.node.name}.`,
                      () => setEdit(undefined),
                    )
                  }
                >
                  <Trash2 aria-hidden />
                  Delete category
                </Button>
              )}
            </div>
          </DialogContent>
        )}
        {edit && edit.kind !== "delete" && (
          <DialogContent
            title={edit.kind === "add" ? `Add to ${edit.parent.name}` : edit.kind === "rename" ? `Rename ${edit.node.name}` : `ID code for ${edit.node.name}`}
            description={edit.kind === "code" || (edit.kind === "add" && edit.coral) ? codeHelp : undefined}
          >
            <form onSubmit={submit} className="space-y-4">
              {error && <Alert>{error}</Alert>}
              {edit.kind !== "code" && (
                <div>
                  <Label htmlFor="cat-name">Name</Label>
                  <Input id="cat-name" name="name" required maxLength={60} defaultValue={edit.kind === "rename" ? edit.node.name : ""} autoFocus />
                </div>
              )}
              {(edit.kind === "code" || (edit.kind === "add" && edit.coral)) && (
                <div>
                  <Label htmlFor="cat-code">ID code</Label>
                  <Input
                    id="cat-code"
                    name="code"
                    required
                    maxLength={3}
                    autoCapitalize="characters"
                    className="t-id w-28 text-[15px] uppercase"
                    placeholder={edit.kind === "code" ? (SUGGESTED_CODE[edit.node.slug] ?? "") : ""}
                    defaultValue={edit.kind === "code" ? (edit.node.specimenCode ?? "") : ""}
                  />
                </div>
              )}
              <Button type="submit" className="w-full" disabled={pending}>
                Save
              </Button>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
