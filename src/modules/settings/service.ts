import "server-only";
import { z } from "zod";
import { env } from "@/env";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import { DEFAULT_STAFF_TOGGLES, type StaffToggles } from "@/modules/auth/permissions";
import { getStaffToggles, type Actor } from "@/modules/auth/session";
import { isValidRecipient } from "@/modules/email/transport";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { MAX_RECIPIENTS, NOTIFICATIONS_KEY, savedRecipients } from "./notifications";

/**
 * Settings (Phase 6 spec Goal 8, Deliverable 6 §9), the Owner's only (`settings.manage`):
 * - Staff permissions: the four Staff switches `can()` reads from Setting['staffPermissions'];
 * - Notifications: who the shop's own emails go to (notifications.ts);
 * - Payments: read-only. HitPay's mode and whether the key and salt are set, never their values (or any part of them),
 *   and the last webhooks received.
 * Every change is audited with its before and after, and takes effect on the next request (nothing is cached).
 */

export const NO_SETTINGS = "Only the Owner can change settings.";
export const STAFF_KEY = "staffPermissions";
const requireSettings = (actor: Actor) => requireCan(actor, "settings.manage", NO_SETTINGS);

/**
 * Saves of one setting take turns: a transaction-scoped advisory lock on a fixed key per setting, taken before the
 * "before" is read. A row lock can't do this for the first save, when the row doesn't exist yet.
 */
export const lockSetting = (tx: Prisma.TransactionClient, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`setting:${key}`}))`;

// ── Staff permissions ──

/**
 * Manage members (memberships design) may be left out: it then keeps its saved value, so a form that doesn't show the
 * switch never turns it back on or off.
 */
const togglesSchema = z.object(
  { viewRevenue: z.boolean(), publish: z.boolean(), changePrices: z.boolean(), manageMembers: z.boolean().optional() },
  "Choose on or off for each switch.",
);

export function staffPermissions(actor: Actor): Promise<Result<{ toggles: StaffToggles }>> {
  return run(async () => {
    await requireSettings(actor);
    return { toggles: await getStaffToggles() };
  });
}

export function updateStaffPermissions(actor: Actor, input: unknown): Promise<Result<{ toggles: StaffToggles }>> {
  return run(async () => {
    await requireSettings(actor);
    const parsed = parse(togglesSchema, input);
    return prisma.$transaction(async (tx) => {
      await lockSetting(tx, STAFF_KEY);
      const row = await tx.setting.findUnique({ where: { key: STAFF_KEY } });
      const before: StaffToggles = { ...DEFAULT_STAFF_TOGGLES, ...((row?.value as Partial<StaffToggles> | null) ?? {}) };
      const toggles: StaffToggles = { ...parsed, manageMembers: parsed.manageMembers ?? before.manageMembers };
      const same = (Object.keys(toggles) as (keyof StaffToggles)[]).every((k) => before[k] === toggles[k]);
      if (same) return { toggles };
      await tx.setting.upsert({
        where: { key: STAFF_KEY },
        update: { value: toggles, updatedBy: actor.id },
        create: { key: STAFF_KEY, value: toggles, updatedBy: actor.id },
      });
      await writeAudit(
        {
          actorUserId: actor.id,
          actorType: "USER",
          action: "settings.staff_permissions_changed",
          entityType: "setting",
          entityId: STAFF_KEY,
          before,
          after: toggles,
        },
        tx,
      );
      return { toggles };
    });
  });
}

// ── Notifications ──

const recipientsSchema = z.object({
  recipients: z.preprocess((v) => (typeof v === "string" ? v.split(/[\s,;]+/) : v), z.array(z.string().max(254, "That address is too long.")).max(50)),
});

/** 1 to 5 addresses, trimmed, lower case, each checked, repeats dropped (first kept). */
function checkRecipients(raw: string[]): string[] {
  const list = [...new Set(raw.map((a) => a.trim().toLowerCase()).filter(Boolean))];
  if (!list.length) refuse("Add at least one address.");
  if (list.length > MAX_RECIPIENTS) refuse(`Up to ${MAX_RECIPIENTS} addresses.`);
  for (const a of list) if (!isValidRecipient(a)) refuse(`“${a}” isn't an email address.`);
  return list;
}

export function notificationSettings(actor: Actor): Promise<Result<{ recipients: string[] }>> {
  return run(async () => {
    await requireSettings(actor);
    return { recipients: await savedRecipients() };
  });
}

export function updateNotifications(actor: Actor, input: unknown): Promise<Result<{ recipients: string[] }>> {
  return run(async () => {
    await requireSettings(actor);
    const recipients = checkRecipients(parse(recipientsSchema, input).recipients);
    return prisma.$transaction(async (tx) => {
      await lockSetting(tx, NOTIFICATIONS_KEY);
      const before = await savedRecipients(tx);
      if (JSON.stringify(before) === JSON.stringify(recipients)) return { recipients };
      await tx.setting.upsert({
        where: { key: NOTIFICATIONS_KEY },
        update: { value: { recipients }, updatedBy: actor.id },
        create: { key: NOTIFICATIONS_KEY, value: { recipients }, updatedBy: actor.id },
      });
      await writeAudit(
        {
          actorUserId: actor.id,
          actorType: "USER",
          action: "settings.notifications_changed",
          entityType: "setting",
          entityId: NOTIFICATIONS_KEY,
          before: { recipients: before },
          after: { recipients },
        },
        tx,
      );
      return { recipients };
    });
  });
}

// ── Payments (read-only) ──

export type PaymentsStatus = {
  /** Live only against HitPay's production API; anything else (the sandbox, a local fake) is not taking real money. */
  mode: "Sandbox" | "Live";
  /** The API's host name (not a secret). */
  host: string;
  keySet: boolean;
  saltSet: boolean;
  /** The latest correctly signed webhook, with what processing made of it in plain words. */
  lastWebhook: { at: Date; status: string } | null;
  /** The latest webhook whose signature didn't match (time only: its body is untrusted). */
  lastInvalid: { at: Date } | null;
};

export const LIVE_HITPAY_HOST = "api.hit-pay.com";

/** What a stored, correctly signed event's processing came to, in words for the Owner. */
export function webhookStatusWords(e: { processedAt: Date | null; attempts: number; note: string | null; processingError: string | null }): string {
  if (!e.processedAt)
    return e.attempts > 0 ? `Not processed yet: failed ${e.attempts} ${e.attempts === 1 ? "time" : "times"}, HitPay retries` : "Received, not processed yet";
  if (e.processingError) return `Not applied: ${e.processingError}`.slice(0, 200);
  return e.note ? `Processed: ${e.note}`.slice(0, 200) : "Processed";
}

export function paymentsStatus(actor: Actor): Promise<Result<PaymentsStatus>> {
  return run(async () => {
    await requireSettings(actor);
    const host = new URL(env.HITPAY_API_BASE).host;
    const [valid, invalid] = await Promise.all([
      prisma.paymentEvent.findFirst({
        where: { signatureValid: true },
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
        select: { receivedAt: true, processedAt: true, attempts: true, note: true, processingError: true },
      }),
      prisma.paymentEvent.findFirst({ where: { signatureValid: false }, orderBy: [{ receivedAt: "desc" }, { id: "desc" }], select: { receivedAt: true } }),
    ]);
    return {
      mode: host === LIVE_HITPAY_HOST ? "Live" : "Sandbox",
      host,
      // Booleans only: the values never leave env.ts.
      keySet: Boolean(env.HITPAY_API_KEY),
      saltSet: Boolean(env.HITPAY_WEBHOOK_SALT),
      lastWebhook: valid ? { at: valid.receivedAt, status: webhookStatusWords(valid) } : null,
      lastInvalid: invalid ? { at: invalid.receivedAt } : null,
    };
  });
}
