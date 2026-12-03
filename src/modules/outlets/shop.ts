import "server-only";
import { connection } from "next/server";
import { activeOutlets, type Outlet } from "./read";

/** Words for a page whose outlet details couldn't be read (outletsIfAvailable gave null). */
export const OUTLETS_UNAVAILABLE = "Outlet details are temporarily unavailable.";

let failing = false;

/** What went wrong, for the log: a driver error can have an empty message, so its name and code are added. */
const describe = (e: unknown) =>
  e instanceof Error ? [e.name, (e as { code?: unknown }).code, e.message].filter((x) => x !== undefined && x !== "").join(" ") : String(e);

/**
 * The open outlets for what only shows them alongside other content (the shop's header and footer, the policies, Our
 * story): null when they can't be read (the database is down), so the page still renders without them instead of
 * failing. Logged once when reading starts failing, and once more after a read works again; never in between, so an
 * outage doesn't log on every page view.
 *
 * Only for outlet details that are extra to a page. A page that needs data to do its job (a coral, the checkout)
 * reads it as usual and lets a failure show the error page.
 */
export async function outletsIfAvailable(): Promise<Outlet[] | null> {
  // Waits for the request first, so a page that prints outlets is rendered when visited, never at build time (the
  // build has no database). Outside the try: during the build it throws to mark the page dynamic, which must go up.
  await connection();
  try {
    const outlets = await activeOutlets();
    if (failing) {
      failing = false;
      console.info("[outlets] reading the outlets works again");
    }
    return outlets;
  } catch (e) {
    if (!failing) {
      failing = true;
      console.error(`[outlets] couldn't read the outlets; shop pages show them without outlet details until it works: ${describe(e)}`);
    }
    return null;
  }
}
