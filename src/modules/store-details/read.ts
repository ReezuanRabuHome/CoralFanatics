import "server-only";
import { connection } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { DEFAULT_STORE_DETAILS, STORE_KEY, readStored, withDefaults, type StoreDetails } from "./rules";

/**
 * The shop's store details, read once and shared (owner-controls design, Part 2). Every reader of the phone, email,
 * delivery fee, delivery days and policy blanks goes through here.
 *
 * They change rarely and only from Settings, so they are kept in this process for a short while (5 seconds, like the
 * outlets) and dropped at once when they are saved here (forgetStoreDetails). Another process (the worker) sees a
 * change within that time at most. The cache is off under tests, which change the row directly.
 */

const CACHE_MS = process.env.NODE_ENV === "test" ? 0 : 5_000;
let cached: { at: number; details: Promise<StoreDetails> } | null = null;

/** Uncached: the row as it is now, over the code defaults. Use inside a transaction (the server's pricing at Pay). */
export async function readStoreDetails(db: Pick<Prisma.TransactionClient, "setting"> = prisma): Promise<StoreDetails> {
  const row = await db.setting.findUnique({ where: { key: STORE_KEY }, select: { value: true } });
  return withDefaults(readStored(row?.value));
}

/** The store details, kept for 5 seconds. A failed read is never kept. */
export function getStoreDetails(): Promise<StoreDetails> {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.details;
  const details = readStoreDetails().catch((e) => {
    cached = null; // never keep a failure
    throw e;
  });
  cached = { at: now, details };
  return details;
}

/** Drops the kept details, so the next read sees a change just saved. */
export function forgetStoreDetails(): void {
  cached = null;
}

let failing = false;

/** What went wrong, for the log: a driver error can have an empty message, so its name and code are added. */
const describe = (e: unknown) =>
  e instanceof Error ? [e.name, (e as { code?: unknown }).code, e.message].filter((x) => x !== undefined && x !== "").join(" ") : String(e);

/**
 * The store details for a shop page that must still render with the database down (the layout's footer, the policy
 * pages): the code defaults when they can't be read. Logged once when reading starts failing, and once more after a
 * read works again; never in between, so an outage doesn't log on every page view.
 */
export async function storeDetailsIfAvailable(read: () => Promise<StoreDetails> = getStoreDetails): Promise<StoreDetails> {
  // Waits for the request first, so the page is rendered when visited, never at build time (the build has no
  // database). Outside the try: during the build it throws to mark the page dynamic, which must go up.
  await connection();
  try {
    const details = await read();
    if (failing) {
      failing = false;
      console.info("[store details] reading the store details works again");
    }
    return details;
  } catch (e) {
    if (!failing) {
      failing = true;
      console.error(`[store details] couldn't read the store details; shop pages show the code defaults until it works: ${describe(e)}`);
    }
    return DEFAULT_STORE_DETAILS;
  }
}
