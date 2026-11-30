"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ACTION_FAILED } from "@/lib/action-failed";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { acceptInviteAction, resetPasswordAction } from "./actions";

/** Shared form for accepting an invite (name + password) and for a reset link (password only). */
export function LinkPasswordForm({ kind, token, email }: { kind: "invite" | "reset"; token: string; email: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password"));
    if (password !== String(form.get("confirm"))) return setError("The two passwords don't match.");
    setBusy(true);
    setError(undefined);
    try {
      const r =
        kind === "invite" ? await acceptInviteAction({ token, name: String(form.get("name")), password }) : await resetPasswordAction({ token, password });
      if (!r.ok) {
        setBusy(false);
        return setError(r.error);
      }
      router.replace(`/admin/sign-in?email=${encodeURIComponent(email)}&${kind === "invite" ? "welcome" : "reset"}=1`);
    } catch {
      setBusy(false);
      setError(ACTION_FAILED);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-8 space-y-5" noValidate>
      {error && <Alert>{error}</Alert>}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      {kind === "invite" && (
        <div>
          <Label htmlFor="name">Your name</Label>
          <Input id="name" name="name" autoComplete="name" required maxLength={100} />
        </div>
      )}
      <div>
        <Label htmlFor="password">{kind === "invite" ? "Choose a password" : "New password"}</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
          aria-describedby="password-hint"
        />
        <p id="password-hint" className="mt-1.5 text-[13px] text-fg-2">
          At least 12 characters. A short sentence is easy to remember.
        </p>
      </div>
      <div>
        <Label htmlFor="confirm">Type it again</Label>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>
        {busy ? "Saving…" : kind === "invite" ? "Create my account" : "Change password"}
      </Button>
    </form>
  );
}
