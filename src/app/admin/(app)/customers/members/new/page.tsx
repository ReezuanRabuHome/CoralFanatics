import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { memberSections } from "@/modules/memberships/service";
import { sgDay } from "@/modules/shared/table-query";
import { AddMemberForm } from "../MemberForm";

export const metadata: Metadata = { title: "Add member" };

/** Add member (`members.manage`). Covers is the Owner's choice (`members.coverage`); everyone else adds Everything. */
export default async function NewMemberPage() {
  const actor = await requirePermission("members.manage");
  const sections = (await isActorAllowed(actor, "members.coverage")) ? await memberSections() : undefined;
  return (
    <div className="mx-auto max-w-[1200px]">
      <Link href="/admin/customers/members" className="-my-2 inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Members
      </Link>
      <h1 className="mt-2 font-heading text-[30px] leading-tight font-medium">Add member</h1>
      <p className="mt-1 text-fg-2">
        For a customer who took a membership in the shop. They don&apos;t need an online account.
        {!sections && " The membership covers everything; only the Owner can change that."}
      </p>
      <AddMemberForm today={sgDay(new Date())} sections={sections} />
    </div>
  );
}
