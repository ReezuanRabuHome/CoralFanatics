import type { Metadata } from "next";
import { SignInForm } from "./SignInForm";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const notice = q.welcome
    ? "Your account is ready. Sign in with your new password."
    : q.reset
      ? "Password changed. Sign in with your new password."
      : undefined;
  return (
    <>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Sign in to the admin</h1>
      <p className="mt-2 text-fg-2">For Coral Fanatics staff. New staff join with an invite from the Owner.</p>
      <SignInForm defaultEmail={q.email ?? ""} notice={notice} />
    </>
  );
}
