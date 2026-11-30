import type { Metadata } from "next";
import { requirePermission } from "@/modules/auth/session";
import LivestockBoard from "./LivestockBoard";

export const metadata: Metadata = { title: "Livestock" };

export default async function LivestockPage() {
  await requirePermission("livestock.status");
  return <LivestockBoard />;
}
