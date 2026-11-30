"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ACTION_FAILED } from "@/lib/action-failed";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/modules/auth/auth-client";

const messageFor = (code?: string, message?: string) =>
  code === "INVALID_EMAIL_OR_PASSWORD" ? "That email or password isn't right." : (message ?? "Sign-in failed. Try again.");

export function SignInForm({ defaultEmail, notice }: { defaultEmail: string; notice?: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      const { data, error } = await authClient.signIn.email({ email: String(form.get("email")), password: String(form.get("password")) });
      if (error) {
        setError(messageFor(error.code, error.message));
        setBusy(false);
        return;
      }
      const twoFactor = (data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect;
      router.replace(twoFactor ? "/admin/two-factor" : "/admin");
      router.refresh();
    } catch {
      setError(ACTION_FAILED);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-8 space-y-5" noValidate>
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert>{error}</Alert>}
      <div>
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="username" required defaultValue={defaultEmail} />
      </div>
      <div>
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
      <p className="text-[13px] text-fg-2">Forgot your password? Ask the Owner for a reset link.</p>
    </form>
  );
}
