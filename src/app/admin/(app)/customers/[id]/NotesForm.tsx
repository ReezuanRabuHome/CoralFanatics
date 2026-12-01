"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import { updateCustomerNotesAction } from "@/modules/customers/actions";

/** The customer's internal notes ("prefers WhatsApp"), for the Owner and the Developer. Never shown to the customer. */
export function NotesForm({ id, notes }: { id: string; notes: string | null }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string }>();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get("notes") ?? "");
    setMessage(undefined);
    start(async () => {
      try {
        const r = await updateCustomerNotesAction({ id, notes: text });
        if (!r.ok) return setMessage({ tone: "error", text: r.error });
        setMessage({ tone: "success", text: "Notes saved." });
        router.refresh();
      } catch {
        setMessage({ tone: "error", text: ACTION_FAILED });
      }
    });
  }

  return (
    <form onSubmit={submit} data-hydrates="" data-ready={ready ? "true" : undefined} className="mt-3 space-y-3">
      <label htmlFor="customer-notes" className="sr-only">
        Notes
      </label>
      <textarea
        id="customer-notes"
        name="notes"
        defaultValue={notes ?? ""}
        maxLength={1000}
        placeholder="Prefers WhatsApp, regular SPS collector…"
        className="min-h-[96px] w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
      />
      <div aria-live="polite">{message && <Alert tone={message.tone}>{message.text}</Alert>}</div>
      <Button type="submit" variant="outline" className="h-11" disabled={pending}>
        Save notes
      </Button>
    </form>
  );
}
