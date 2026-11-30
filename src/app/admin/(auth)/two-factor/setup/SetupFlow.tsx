"use client";

import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useState } from "react";
import { ACTION_FAILED } from "@/lib/action-failed";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/modules/auth/auth-client";

type Enabled = { qr: string; secret: string; backupCodes: string[] };

/** Password → scan QR (or type the key) → confirm a code → save the 10 backup codes, shown once. */
export function SetupFlow() {
  const router = useRouter();
  const [step, setStep] = useState<"password" | "scan" | "codes">("password");
  const [enabled, setEnabled] = useState<Enabled>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const { data, error } = await authClient.twoFactor.enable({ password: String(new FormData(e.currentTarget).get("password")) });
      if (error || !data || !("totpURI" in data))
        return setError(error?.code === "INVALID_PASSWORD" ? "That password isn't right." : (error?.message ?? "Couldn't start setup. Try again."));
      const secret = new URL(data.totpURI).searchParams.get("secret") ?? "";
      const qr = await QRCode.toDataURL(data.totpURI, { margin: 1, width: 220, color: { dark: "#0a1733", light: "#ffffff" } });
      setEnabled({ qr, secret, backupCodes: data.backupCodes });
      setStep("scan");
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  async function confirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const { error } = await authClient.twoFactor.verifyTotp({ code: String(new FormData(e.currentTarget).get("code")).trim() });
      if (error) return setError("That code isn't right. Wait for a new code in the app and try again.");
      setStep("codes");
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  if (step === "password")
    return (
      <form onSubmit={start} className="mt-8 space-y-5">
        {error && <Alert>{error}</Alert>}
        <div>
          <Label htmlFor="password">Password</Label>
          <Input id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy ? "Checking…" : "Continue"}
        </Button>
      </form>
    );

  if (step === "scan" && enabled)
    return (
      <form onSubmit={confirm} className="mt-8 space-y-5">
        {error && <Alert>{error}</Alert>}
        <ol className="list-decimal space-y-2 pl-5 text-fg-2">
          <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator or 1Password).</li>
          <li>Scan this code, or type the key below.</li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        {/* eslint-disable-next-line @next/next/no-img-element -- generated data URI, not a photo */}
        <img src={enabled.qr} alt="QR code for your authenticator app" width={220} height={220} className="rounded-[6px] bg-white p-2" />
        <p className="text-[13px] text-fg-2">
          Key:{" "}
          <span data-testid="totp-secret" className="t-id text-[13px] break-all text-fg">
            {enabled.secret.match(/.{1,4}/g)?.join(" ")}
          </span>
        </p>
        <div>
          <Label htmlFor="code">Code from your authenticator app</Label>
          <Input id="code" name="code" autoComplete="one-time-code" inputMode="numeric" maxLength={6} required className="tabular tracking-[0.2em]" />
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy ? "Checking…" : "Turn on two-factor login"}
        </Button>
      </form>
    );

  return (
    <div className="mt-8 space-y-5">
      <Alert tone="success">Two-factor login is on.</Alert>
      <p className="text-fg-2">
        Save these backup codes somewhere safe, away from your phone. Each one works once if you lose your phone. They won&apos;t be shown again.
      </p>
      <ul data-testid="backup-codes" className="grid grid-cols-2 gap-2 rounded-[10px] border border-line bg-surface-2 p-4">
        {enabled?.backupCodes.map((c) => (
          <li key={c} className="t-id text-[14px] text-fg">
            {c}
          </li>
        ))}
      </ul>
      <Button
        size="lg"
        className="w-full"
        onClick={() => {
          router.replace("/admin");
          router.refresh();
        }}
      >
        I&apos;ve saved these codes
      </Button>
    </div>
  );
}
