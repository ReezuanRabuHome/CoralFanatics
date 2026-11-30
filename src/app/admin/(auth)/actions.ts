"use server";
import { acceptInvite, consumeResetLink, TokenError } from "@/modules/users/tokens";

/**
 * Public actions for people who aren't signed in yet. The one-time token (256 bits, stored hashed,
 * expiring, single use) is the credential; nothing else is trusted from the request.
 */

export async function acceptInviteAction(input: { token: string; name: string; password: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await acceptInvite({ token: String(input.token), name: String(input.name), password: String(input.password) });
    return { ok: true };
  } catch (e) {
    if (e instanceof TokenError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function resetPasswordAction(input: { token: string; password: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await consumeResetLink({ token: String(input.token), password: String(input.password) });
    return { ok: true };
  } catch (e) {
    if (e instanceof TokenError) return { ok: false, error: e.message };
    throw e;
  }
}
