import type { Metadata } from "next";
import { peekToken } from "@/modules/users/tokens";
import { LinkPasswordForm } from "../../LinkPasswordForm";

export const metadata: Metadata = { title: "Choose a new password" };

export default async function ResetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const reset = await peekToken(token, "PASSWORD_RESET");
  if (!reset)
    return (
      <>
        <h1 className="font-heading text-[30px] leading-tight font-medium">This link can&apos;t be used</h1>
        <p className="mt-2 text-fg-2">Reset links work once and expire after 2 hours. Ask the Owner for a new one.</p>
      </>
    );
  return (
    <>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Choose a new password</h1>
      <p className="mt-2 text-fg-2">
        For <span className="text-fg">{reset.email}</span>. You&apos;ll be signed out everywhere else. Your two-factor login stays as it is.
      </p>
      <LinkPasswordForm kind="reset" token={token} email={reset.email} />
    </>
  );
}
