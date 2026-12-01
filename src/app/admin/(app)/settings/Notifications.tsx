"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import { updateNotificationsAction } from "@/modules/settings/actions";

/** Who the shop's "new order" and "needs a look" emails go to: 1 to 5 addresses, one per line. */
export function Notifications({ recipients, max }: { recipients: string[]; max: number }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string }>();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get("recipients") ?? "");
    setMessage(undefined);
    start(async () => {
      try {
        const r = await updateNotificationsAction({ recipients: text });
        if (!r.ok) return setMessage({ tone: "error", text: r.error });
        setMessage({ tone: "success", text: `Saved. New-order emails go to ${r.recipients.join(", ")}.` });
        router.refresh();
      } catch {
        setMessage({ tone: "error", text: ACTION_FAILED });
      }
    });
  }

  return (
    <form onSubmit={submit} data-hydrates="" data-ready={ready ? "true" : undefined} className="space-y-3" noValidate>
      <div>
        <label htmlFor="notification-recipients" className="font-semibold">
          Email addresses
        </label>
        <p id="notification-recipients-hint" className="text-[13px] text-fg-2">
          One per line, up to {max}.
        </p>
        <textarea
          id="notification-recipients"
          name="recipients"
          aria-describedby="notification-recipients-hint"
          defaultValue={recipients.join("\n")}
          rows={3}
          spellCheck={false}
          autoCapitalize="none"
          className="mt-2 w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          placeholder="name@example.com"
        />
      </div>
      <div aria-live="polite">{message && <Alert tone={message.tone}>{message.text}</Alert>}</div>
      <Button type="submit" className="h-11" disabled={pending}>
        Save recipients
      </Button>
    </form>
  );
}
