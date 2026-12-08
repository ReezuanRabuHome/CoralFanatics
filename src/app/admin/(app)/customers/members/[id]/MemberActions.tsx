"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import { changeMemberCodeAction, endMemberAction, removeMemberDetailsAction, renewMemberAction, setMemberCoverageAction } from "@/modules/memberships/actions";
import type { Coverage, MemberState } from "@/modules/memberships/rules";
import { CoversFields, coverageFrom, EditMemberForm, type Section } from "../MemberForm";

type Member = {
  id: string;
  code: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  note: string | null;
  ratePercent: number;
  state: MemberState;
  detailsRemoved: boolean;
  coverage: Coverage;
  /** The end Renew would set, as the page writes days. */
  renewTo: string;
};

type Open = "edit" | "code" | "renew" | "end" | "covers" | "remove" | null;

/**
 * The actions on a member's page, each only for those who may use it (the service re-checks every one):
 * Edit details, Change code, Renew and End now (`members.manage`); Covers (`members.coverage`, the Owner);
 * Remove details (`customers.pdpa`, the Owner, an ended membership only, with the code typed).
 */
export function MemberActions({
  member: m,
  can,
  sections,
}: {
  member: Member;
  can: { manage: boolean; coverage: boolean; pdpa: boolean };
  sections: Section[];
}) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<Open>(null);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  const live = !m.detailsRemoved;
  const ended = m.state === "ENDED";
  const buttons: { key: Exclude<Open, null>; label: string; show: boolean; variant?: "outline" | "danger" }[] = [
    { key: "edit", label: "Edit details", show: can.manage && live },
    { key: "code", label: "Change code", show: can.manage && live },
    { key: "renew", label: "Renew", show: can.manage && live },
    { key: "covers", label: "Change what it covers", show: can.coverage && live },
    { key: "end", label: "End now", show: can.manage && live && !ended, variant: "danger" },
    { key: "remove", label: "Remove details", show: can.pdpa && live && ended, variant: "danger" },
  ];
  const shown = buttons.filter((b) => b.show);

  function close() {
    setOpen(null);
    setError(undefined);
  }

  function finish(message: string) {
    setOpen(null);
    setError(undefined);
    setDone(message);
    router.refresh();
  }

  /** Runs an action from a dialog: its refusal shows in the dialog, success closes it and says what changed. */
  function act(call: () => Promise<{ ok: boolean; error?: string }>, message: string) {
    setError(undefined);
    start(async () => {
      try {
        const r = await call();
        if (!r.ok) return setError(r.error);
        finish(message);
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  const form = (onSubmit: (f: FormData) => void) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSubmit(new FormData(e.currentTarget));
  };

  const footer = (submit: string, variant: "primary" | "destructive" = "primary") => (
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" className="h-11" onClick={close}>
        Cancel
      </Button>
      <Button type="submit" variant={variant} className="h-11" disabled={pending}>
        {submit}
      </Button>
    </div>
  );

  return (
    <div data-member-actions="" data-hydrates="" data-ready={ready ? "true" : undefined} className="mt-3 space-y-3">
      <div aria-live="polite">{done && <Alert tone="success">{done}</Alert>}</div>
      {shown.length === 0 ? (
        <p className="text-fg-2">Nothing to change here.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {shown.map((b) => (
            <Button
              key={b.key}
              variant={b.variant ?? "outline"}
              className="h-11"
              disabled={pending}
              onClick={() => {
                setDone(undefined);
                setOpen(b.key);
              }}
            >
              {b.label}
            </Button>
          ))}
        </div>
      )}
      {can.manage && live && ended && <p className="text-[13px] text-fg-2">Renew brings an ended membership back for a year from today.</p>}

      <Dialog open={open !== null} onOpenChange={(v) => !v && close()}>
        {open === "edit" && m.name !== null && (
          <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-[560px] overflow-y-auto" title="Edit details">
            <EditMemberForm
              member={{ id: m.id, name: m.name, email: m.email, phone: m.phone, note: m.note, ratePercent: m.ratePercent }}
              onDone={() => finish("Details saved.")}
              onCancel={close}
            />
          </DialogContent>
        )}

        {open === "code" && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            title="Change code"
            description={`${m.code} stops working at once and is never given out again. Tell the member their new code.`}
          >
            <form
              noValidate
              className="space-y-4"
              onSubmit={form((f) => {
                const code = String(f.get("code") ?? "");
                act(() => changeMemberCodeAction({ id: m.id, code }), `Code changed to ${code.trim().toUpperCase()}.`);
              })}
            >
              {error && <Alert>{error}</Alert>}
              <div>
                <Label htmlFor="member-new-code">New code</Label>
                <Input
                  id="member-new-code"
                  name="code"
                  required
                  maxLength={20}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  aria-describedby="member-new-code-hint"
                  className="font-mono uppercase"
                />
                <p id="member-new-code-hint" className="mt-1 text-[13px] text-fg-2">
                  4 to 20 letters and numbers, no spaces.
                </p>
              </div>
              {footer("Change code")}
            </form>
          </DialogContent>
        )}

        {open === "renew" && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            title={`Renew until ${m.renewTo}?`}
            description={`The same code, ${m.code}, keeps working until then. Orders and Saved keep counting.`}
          >
            <form noValidate className="space-y-4" onSubmit={form(() => act(() => renewMemberAction({ id: m.id }), `Renewed until ${m.renewTo}.`))}>
              {error && <Alert>{error}</Alert>}
              {footer("Renew")}
            </form>
          </DialogContent>
        )}

        {open === "end" && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            title="End this membership now?"
            description={`${m.code} stops working at once. Renew brings it back.`}
          >
            <form
              noValidate
              className="space-y-4"
              onSubmit={form((f) => {
                const reason = String(f.get("reason") ?? "");
                act(() => endMemberAction({ id: m.id, reason }), "Membership ended.");
              })}
            >
              {error && <Alert>{error}</Alert>}
              <div>
                <Label htmlFor="member-end-reason">Reason</Label>
                <textarea
                  id="member-end-reason"
                  name="reason"
                  required
                  maxLength={200}
                  aria-describedby="member-end-reason-hint"
                  className="min-h-[72px] w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg focus:border-focus focus:outline-none"
                />
                <p id="member-end-reason-hint" className="mt-1 text-[13px] text-fg-2">
                  For the shop&apos;s records, up to 200 characters. The member doesn&apos;t see it.
                </p>
              </div>
              {footer("End membership")}
            </form>
          </DialogContent>
        )}

        {open === "covers" && (
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" title="What this membership covers">
            <form
              noValidate
              className="space-y-4"
              onSubmit={form((f) => act(() => setMemberCoverageAction({ id: m.id, coverage: coverageFrom(f) }), "Covers saved."))}
            >
              {error && <Alert>{error}</Alert>}
              <CoversFields idPrefix="member-covers" sections={sections} initial={m.coverage} />
              {footer("Save")}
            </form>
          </DialogContent>
        )}

        {open === "remove" && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            title="Remove this member's details?"
            description="For a PDPA request. This can't be undone."
          >
            <form
              noValidate
              className="space-y-4"
              onSubmit={form((f) => {
                const confirm = String(f.get("confirm") ?? "");
                act(() => removeMemberDetailsAction({ id: m.id, confirm }), "Details removed. The code stays retired; the orders are kept.");
              })}
            >
              {error && <Alert>{error}</Alert>}
              <div>
                <p className="font-semibold">Removed</p>
                <p className="mt-1 text-fg-2">The member&apos;s name, email, phone and staff note.</p>
              </div>
              <div>
                <p className="font-semibold">Kept</p>
                <p className="mt-1 text-fg-2">The code (never given out again), the rate, the dates and the orders with their discounts.</p>
              </div>
              <div>
                <Label htmlFor="member-remove-confirm">Type the code to confirm</Label>
                <p id="member-remove-confirm-hint" className="mb-1.5 font-mono text-[13px] text-fg-2">
                  {m.code}
                </p>
                <Input
                  id="member-remove-confirm"
                  name="confirm"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  aria-describedby="member-remove-confirm-hint"
                  className="font-mono"
                  required
                />
              </div>
              {footer("Remove details", "destructive")}
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
