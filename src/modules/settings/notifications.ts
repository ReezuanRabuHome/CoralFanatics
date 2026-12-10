import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { isValidRecipient } from "@/modules/email/transport";
import { readStoreDetails } from "@/modules/store-details/read";

/**
 * Who the shop's own emails go to: the "new order" and "needs a look" emails (Settings → Notifications, Deliverable 6
 * §9). The Owner saves 1 to 5 addresses in Setting['notifications']; until then they go to the shop email in Store
 * details (its code default until saved, as in Phase 5). The webhook reads this when it queues those emails, inside its
 * own transaction, and both reads are in it.
 */

export const NOTIFICATIONS_KEY = "notifications";
export const MAX_RECIPIENTS = 5;

type Db = Pick<Prisma.TransactionClient, "setting">;

/** The shop email from Store details, read with the same client (so inside the caller's transaction). */
const shopEmail = async (db: Db) => (await readStoreDetails(db)).email;

/** The saved addresses (lower case, checked), or [] when none are saved. Anything unreadable in the row is ignored. */
export async function savedRecipients(db: Db = prisma): Promise<string[]> {
  const row = await db.setting.findUnique({ where: { key: NOTIFICATIONS_KEY } });
  const list = (row?.value as { recipients?: unknown } | null)?.recipients;
  if (!Array.isArray(list)) return [];
  return list.filter((v): v is string => typeof v === "string" && isValidRecipient(v)).slice(0, MAX_RECIPIENTS);
}

/** Every address the shop's own emails go to now: the saved ones, or the shop email from Store details. Never empty. */
export async function notificationRecipients(db: Db = prisma): Promise<string[]> {
  const saved = await savedRecipients(db);
  return saved.length ? saved : [await shopEmail(db)];
}

/** Every address the shop's own emails have gone to: the saved ones and the shop email (the PDPA tools leave these out). */
export async function shopAddresses(db: Db = prisma): Promise<string[]> {
  return [...new Set([await shopEmail(db), ...(await savedRecipients(db))].map((a) => a.toLowerCase()))];
}
