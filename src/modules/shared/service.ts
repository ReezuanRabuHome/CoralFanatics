import "server-only";
import { z } from "zod";
import { can, type Permission } from "@/modules/auth/permissions";
import type { Actor } from "@/modules/auth/session";
import { getStaffToggles } from "@/modules/auth/session";

/** Shared shape for actor-explicit services: rule refusals come back as { ok: false, error }, never thrown. */
export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

export class Refusal extends Error {}
export const refuse = (message: string): never => {
  throw new Refusal(message);
};

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  return r.success ? r.data : refuse(r.error.issues[0]?.message ?? "That request isn't valid.");
}

export async function run<T extends object>(fn: () => Promise<T>, also: (new (...a: never[]) => Error)[] = []): Promise<Result<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    if (e instanceof Refusal || also.some((C) => e instanceof C)) return { ok: false, error: (e as Error).message };
    throw e;
  }
}

/** Refuses unless the actor holds the permission (Staff toggles read from settings). */
export async function requireCan(actor: Actor, p: Permission, message: string): Promise<void> {
  if (!can(actor, p, await getStaffToggles())) refuse(message);
}
