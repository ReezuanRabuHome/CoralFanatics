"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import type { StaffToggles } from "@/modules/auth/permissions";
import { updateStaffPermissionsAction } from "@/modules/settings/actions";

const SWITCHES: { key: keyof StaffToggles; label: string; hint: string }[] = [
  { key: "viewRevenue", label: "View revenue", hint: "Sales figures on the Overview, and each customer's total spent." },
  { key: "publish", label: "Publish", hint: "Put corals and products on the shop, and take them off." },
  {
    key: "changePrices",
    label: "Change prices",
    hint: "Change the price of a coral or product that has been on sale, and record an in-store sale at another price. Staff can always price a new one before its first publish.",
  },
  {
    key: "manageMembers",
    label: "Manage members",
    hint: "Add, edit, renew and end memberships, and change their codes. Only the Owner chooses what a membership covers.",
  },
];

/** The Owner's switches for what Staff may do (Deliverable 6 §10, "configurable"). Saved together, audited. */
export function StaffPermissions({ toggles }: { toggles: StaffToggles }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string }>();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const input = Object.fromEntries(SWITCHES.map((s) => [s.key, form.get(s.key) === "on"]));
    setMessage(undefined);
    start(async () => {
      try {
        const r = await updateStaffPermissionsAction(input);
        if (!r.ok) return setMessage({ tone: "error", text: r.error });
        setMessage({ tone: "success", text: "Saved. Staff see the change on their next page." });
        router.refresh();
      } catch {
        setMessage({ tone: "error", text: ACTION_FAILED });
      }
    });
  }

  return (
    <form onSubmit={submit} data-hydrates="" data-ready={ready ? "true" : undefined} aria-label="Staff permissions">
      <ul className="divide-y divide-line">
        {SWITCHES.map((s) => (
          <li key={s.key}>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 py-3">
              <input
                type="checkbox"
                role="switch"
                name={s.key}
                aria-describedby={`staff-${s.key}-hint`}
                defaultChecked={toggles[s.key]}
                className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]"
              />
              <span>
                <span className="block font-semibold">{s.label}</span>
                <span id={`staff-${s.key}-hint`} className="block text-[13px] text-fg-2">
                  {s.hint}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div aria-live="polite" className="mt-2">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
      </div>
      <Button type="submit" className="mt-3 h-11" disabled={pending}>
        Save Staff permissions
      </Button>
    </form>
  );
}
