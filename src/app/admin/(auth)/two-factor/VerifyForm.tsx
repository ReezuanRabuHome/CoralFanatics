"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ACTION_FAILED } from "@/lib/action-failed";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/modules/auth/auth-client";

export function VerifyForm() {
  const router = useRouter();
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code")).trim();
    setBusy(true);
    setError(undefined);
    try {
      const { error } = backup ? await authClient.twoFactor.verifyBackupCode({ code }) : await authClient.twoFactor.verifyTotp({ code });
      if (error) {
        setError(error.status === 429 || error.status === 403 ? (error.message ?? "Try again later.") : "That code isn't right. Check the app and try again.");
        setBusy(false);
        if (error.code === "INVALID_TWO_FACTOR_COOKIE") router.replace("/admin/sign-in");
        return;
      }
      router.replace("/admin");
      router.refresh();
    } catch {
      setError(ACTION_FAILED);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-8 space-y-5" noValidate>
      {error && <Alert>{error}</Alert>}
      <div>
        <Label htmlFor="code">{backup ? "Backup code" : "Code from your authenticator app"}</Label>
        <Input
          id="code"
          name="code"
          key={backup ? "backup" : "totp"}
          autoComplete="one-time-code"
          inputMode={backup ? "text" : "numeric"}
          pattern={backup ? undefined : "[0-9]{6}"}
          maxLength={backup ? 11 : 6}
          required
          autoFocus
          className="tabular tracking-[0.2em]"
        />
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>
        {busy ? "Checking…" : "Verify"}
      </Button>
      <button type="button" className="link text-[14px]" onClick={() => setBackup((b) => !b)}>
        {backup ? "Use the authenticator app instead" : "Lost your phone? Use a backup code"}
      </button>
    </form>
  );
}
