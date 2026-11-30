/**
 * Recovery for someone who lost both their two-factor device and their backup codes (Owners included).
 * Needs server access, so only whoever runs the server can do it. Audited.
 *   npm run admin:reset-two-factor -- --email owner@example.com
 */
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import { normaliseEmail } from "@/modules/auth/rate-limit";
import { argValue, isMain } from "./cli-args";

export async function main(argv: string[]): Promise<number> {
  const email = normaliseEmail(argValue(argv, "--email"));
  if (!email) {
    console.error("Usage: npm run admin:reset-two-factor -- --email someone@example.com");
    return 1;
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error(`No admin account for ${email}.`);
    return 1;
  }
  console.warn("Warning: this removes two-factor login and signs the person out everywhere.");
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: false } });
    await tx.twoFactor.deleteMany({ where: { userId: user.id } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await writeAudit(
      {
        actorType: "SYSTEM",
        action: "user.two_factor_reset_cli",
        entityType: "user",
        entityId: user.id,
        before: { twoFactorEnabled: user.twoFactorEnabled },
        after: { twoFactorEnabled: false },
      },
      tx,
    );
  });
  console.log(`Two-factor login cleared for ${email}. They must set it up again at next sign-in.`);
  return 0;
}

if (isMain("scripts/admin-reset-two-factor.ts")) main(process.argv.slice(2)).then((code) => prisma.$disconnect().then(() => process.exit(code)));
