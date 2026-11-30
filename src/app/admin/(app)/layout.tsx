import { AdminShell } from "@/components/admin/AdminShell";
import { requireActor } from "@/modules/auth/session";

/** Signed-in admin. Each page still checks its own permission (layouts don't re-run on every navigation). */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireActor();
  return <AdminShell actor={actor}>{children}</AdminShell>;
}
