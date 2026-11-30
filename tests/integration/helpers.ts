import { createPrisma } from "@/lib/db";
import type { PrismaClient } from "@/generated/prisma/client";

export const db: PrismaClient = createPrisma(process.env.DATABASE_URL_TEST);

/** Empties every table except the sequence rows the migration created. */
export async function resetData(client: PrismaClient = db): Promise<void> {
  const rows = await client.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'OrderSequence', 'SpecimenSequence')`;
  if (rows.length) await client.$executeRawUnsafe(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await client.$executeRawUnsafe(`UPDATE "OrderSequence" SET "nextValue" = 10001`);
  await client.$executeRawUnsafe(`UPDATE "SpecimenSequence" SET "nextValue" = 1`);
}
