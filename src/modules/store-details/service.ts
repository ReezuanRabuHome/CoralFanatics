import "server-only";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { lockSetting, NO_SETTINGS } from "@/modules/settings/service";
import { parse, requireCan, run, type Result } from "@/modules/shared/service";
import { forgetStoreDetails } from "./read";
import {
  readStored,
  STORE_KEY,
  storeDetailsForm,
  toForm,
  withDefaults,
  type StoreDetails,
  type StoreDetailsFormValues,
  type StoredStoreDetails,
} from "./rules";

/**
 * Settings → Store details (owner-controls design, Part 2), with `settings.manage`. A save replaces the stored row
 * with what the form holds (a blank field leaves the row, so it reads its code default again) and writes one audit row
 * with the before and after; a save that changes nothing writes nothing.
 */

/** The same row whatever order its keys were written in (the database's JSON keeps its own key order). */
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
        )
      : v;
const same = (a: StoredStoreDetails, b: StoredStoreDetails) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export function storeDetailsForEdit(actor: Actor): Promise<Result<{ form: StoreDetailsFormValues; details: StoreDetails }>> {
  return run(async () => {
    await requireCan(actor, "settings.manage", NO_SETTINGS);
    const row = await prisma.setting.findUnique({ where: { key: STORE_KEY }, select: { value: true } });
    const stored = readStored(row?.value);
    return { form: toForm(stored), details: withDefaults(stored) };
  });
}

export function updateStoreDetails(actor: Actor, input: unknown): Promise<Result<{ details: StoreDetails }>> {
  return run(async () => {
    await requireCan(actor, "settings.manage", NO_SETTINGS);
    const stored = parse(storeDetailsForm, input);
    await prisma.$transaction(async (tx) => {
      await lockSetting(tx, STORE_KEY);
      const row = await tx.setting.findUnique({ where: { key: STORE_KEY }, select: { value: true } });
      const before = readStored(row?.value);
      if (same(before, stored)) return;
      await tx.setting.upsert({
        where: { key: STORE_KEY },
        update: { value: stored, updatedBy: actor.id },
        create: { key: STORE_KEY, value: stored, updatedBy: actor.id },
      });
      await writeAudit(
        {
          actorUserId: actor.id,
          actorType: "USER",
          action: "settings.store_details_changed",
          entityType: "setting",
          entityId: STORE_KEY,
          before,
          after: stored,
        },
        tx,
      );
    });
    forgetStoreDetails();
    return { details: withDefaults(stored) };
  });
}
