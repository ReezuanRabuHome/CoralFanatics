import type { Prisma } from "@/generated/prisma/client";

/** Coral IDs: CF-<category code>-<number>, four digits zero-padded (five from 10000). Never reused. */
export function formatSpecimenCode(code: string, n: number): string {
  return `CF-${code}-${String(n).padStart(4, "0")}`;
}

export function isValidCategoryCode(code: string): boolean {
  return /^[A-Z]{3}$/.test(code);
}

/**
 * Takes the next number for a category code inside the caller's transaction. The row lock taken
 * by UPDATE … RETURNING serialises concurrent creates, so two corals never get the same number.
 */
export async function takeSpecimenCode(tx: Prisma.TransactionClient, code: string): Promise<string> {
  await tx.$executeRaw`INSERT INTO "SpecimenSequence" ("prefix", "nextValue") VALUES (${code}, 1) ON CONFLICT ("prefix") DO NOTHING`;
  const [row] = await tx.$queryRaw<{ n: number }[]>`
    UPDATE "SpecimenSequence" SET "nextValue" = "nextValue" + 1 WHERE "prefix" = ${code} RETURNING "nextValue" - 1 AS n`;
  return formatSpecimenCode(code, Number(row!.n));
}
