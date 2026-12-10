/**
 * Recovery for someone who can't sign in and has nobody to send them a reset link (the only Owner, usually).
 * Needs server access, so only whoever runs the server can do it. Audited.
 *   npm run admin:reset-password                                   lists the active admin accounts
 *   npm run admin:reset-password -- --email owner@example.com      prints a one-use reset link (valid 2 hours)
 * The link sets a new password and signs the person out everywhere; two-factor login stays as it was.
 */
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import { normaliseEmail } from "@/modules/auth/rate-limit";
import { createResetLink, RESET_HOURS } from "@/modules/users/tokens";
import { argValue, isMain } from "./cli-args";

const ROLE_NAMES: Record<string, string> = { DEVELOPER: "Developer", OWNER: "Owner", STAFF: "Staff" };

export async function main(argv: string[]): Promise<number> {
  const raw = argValue(argv, "--email");
  if (!raw) {
    const users = await prisma.user.findMany({
      where: { status: "ACTIVE" },
      orderBy: [{ role: "asc" }, { email: "asc" }],
      select: { email: true, role: true },
    });
    console.log(users.length ? "Active admin accounts:" : "No active admin accounts.");
    for (const u of users) console.log(`  ${u.email} (${ROLE_NAMES[u.role] ?? u.role})`);
    if (users.length) console.log("Then: npm run admin:reset-password -- --email <one of these>");
    return 0;
  }
  const email = normaliseEmail(raw);
  const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
  if (!user || user.status !== "ACTIVE") {
    console.error(`No active admin account for ${email ?? raw}. Run without --email to list them.`);
    return 1;
  }
  const { url } = await createResetLink({ userId: user.id, createdById: null });
  await writeAudit({ actorType: "SYSTEM", action: "user.reset_link_cli", entityType: "user", entityId: user.id, after: { email: user.email } });
  console.log(`Password reset link for ${user.email} (valid ${RESET_HOURS} hours, one use):\n${url}`);
  return 0;
}

if (isMain("scripts/admin-reset-password.ts")) main(process.argv.slice(2)).then((code) => prisma.$disconnect().then(() => process.exit(code)));
