import "server-only";
import { connection } from "next/server";
import { activeOutlets, type Outlet } from "./read";

/**
 * The open outlets for a shop page. Waits for the request first (connection()), so a page that prints outlets is
 * rendered when visited, never at build time (the build has no database).
 */
export async function shopOutlets(): Promise<Outlet[]> {
  await connection();
  return activeOutlets();
}
