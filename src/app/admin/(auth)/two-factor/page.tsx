import type { Metadata } from "next";
import { VerifyForm } from "./VerifyForm";

export const metadata: Metadata = { title: "Two-factor login" };

export default function TwoFactorPage() {
  return (
    <>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Enter your code</h1>
      <p className="mt-2 text-fg-2">Open your authenticator app and enter the 6-digit code for Coral Fanatics.</p>
      <VerifyForm />
    </>
  );
}
