import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getActor, needsTwoFactorSetup } from "@/modules/auth/session";
import { SetupFlow } from "./SetupFlow";

export const metadata: Metadata = { title: "Set up two-factor login" };

export default async function TwoFactorSetupPage() {
  const actor = await getActor();
  if (!actor) redirect("/admin/sign-in");
  if (actor.twoFactorEnabled) redirect("/admin");
  const required = needsTwoFactorSetup(actor);
  return (
    <>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Set up two-factor login</h1>
      <p className="mt-2 text-fg-2">
        {required
          ? "Your account needs a code from your phone as well as your password. It takes about two minutes."
          : "Add a code from your phone to your password, so a stolen password alone can't open the admin."}
      </p>
      <SetupFlow />
    </>
  );
}
