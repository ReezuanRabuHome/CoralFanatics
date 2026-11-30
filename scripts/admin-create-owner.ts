/**
 * One-time: creates the first Owner's invite and prints the link.
 *   npm run admin:create-owner -- --email owner@example.com
 * Refuses if an active Owner already exists (they invite everyone else from Users & roles).
 */
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import { normaliseEmail } from "@/modules/auth/rate-limit";
import { createInvite, INVITE_HOURS, TokenError } from "@/modules/users/tokens";
import { argValue, isMain } from "./cli-args";

export async function main(argv: string[]): Promise<number> {
  const email = argValue(argv, "--email");
  if (!email) {
    console.error("Usage: npm run admin:create-owner -- --email owner@example.com");
    return 1;
  }
  if (await prisma.user.count({ where: { role: "OWNER", status: "ACTIVE" } })) {
    console.error("An active Owner already exists. Ask them to invite you.");
    return 1;
  }
  try {
    const { url } = await createInvite({ email, role: "OWNER", createdById: null });
    await writeAudit({
      actorType: "SYSTEM",
      action: "user.owner_bootstrap_invite",
      entityType: "user",
      entityId: normaliseEmail(email)!,
      after: { role: "OWNER" },
    });
    console.log(`Owner invite for ${normaliseEmail(email)} (valid ${INVITE_HOURS} hours, one use):\n${url}`);
    return 0;
  } catch (e) {
    console.error(e instanceof TokenError ? e.message : e);
    return 1;
  }
}

if (isMain("scripts/admin-create-owner.ts")) main(process.argv.slice(2)).then((code) => prisma.$disconnect().then(() => process.exit(code)));
