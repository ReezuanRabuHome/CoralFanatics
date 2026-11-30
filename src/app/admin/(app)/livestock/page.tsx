import type { Metadata } from "next";
import { requirePermission } from "@/modules/auth/session";
import { PrototypeMarker } from "@/components/admin/PrototypeMarker";
import LivestockBoard from "./LivestockBoard";

export const metadata: Metadata = { title: "Livestock" };

export default async function LivestockPage() {
  await requirePermission("livestock.status");
  return (
    <>
      <PrototypeMarker phase={3} />
      <LivestockBoard />
    </>
  );
}
