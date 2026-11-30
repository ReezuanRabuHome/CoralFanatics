import type { Metadata } from "next";
import { requirePermission } from "@/modules/auth/session";
import { listUsers } from "@/modules/users/service";
import { UsersScreen } from "./UsersScreen";

export const metadata: Metadata = { title: "Users & roles" };

export default async function UsersPage() {
  const actor = await requirePermission("users.manage");
  const r = await listUsers(actor);
  if (!r.ok) throw new Error(r.error);
  return <UsersScreen users={r.users} invites={r.invites} actor={{ id: actor.id, role: actor.role }} />;
}
