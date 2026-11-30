import type { Metadata } from "next";
import { peekToken } from "@/modules/users/tokens";
import { LinkPasswordForm } from "../../LinkPasswordForm";

export const metadata: Metadata = { title: "Join the admin" };

const roleName = { OWNER: "Owner", DEVELOPER: "Developer", STAFF: "Staff" } as const;

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await peekToken(token, "INVITE");
  if (!invite)
    return (
      <>
        <h1 className="font-heading text-[30px] leading-tight font-medium">This invite can&apos;t be used</h1>
        <p className="mt-2 text-fg-2">It may have expired, been used already, or been replaced by a newer invite. Ask the Owner to send a new one.</p>
      </>
    );
  return (
    <>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Join the Coral Fanatics admin</h1>
      <p className="mt-2 text-fg-2">
        You&apos;re invited as {invite.role ? roleName[invite.role] : "Staff"} with <span className="text-fg">{invite.email}</span>.
        {invite.role === "OWNER" || invite.role === "DEVELOPER" ? " You'll set up two-factor login next." : ""}
      </p>
      <LinkPasswordForm kind="invite" token={token} email={invite.email} />
    </>
  );
}
