import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The founding outlets' INSERT, read from the outlets migration (between its `founding-outlets` markers), so the
 * confirmed facts live in one place. The TEST seed and the integration tests' reset run it after emptying the
 * database; it does nothing for an outlet that is already there (ON CONFLICT DO NOTHING).
 */
export function foundingOutletsSql(root = process.cwd()): string {
  const dir = join(root, "prisma", "migrations");
  const name = readdirSync(dir).find((d) => /^\d+_outlets$/.test(d));
  if (!name) throw new Error("The outlets migration is missing");
  const sql = readFileSync(join(dir, name, "migration.sql"), "utf8");
  const block = /-- founding-outlets:begin\n([\s\S]*?)-- founding-outlets:end/.exec(sql)?.[1];
  if (!block) throw new Error("The outlets migration has no founding-outlets block");
  return block;
}

/** The founding outlets' ids, as the migration creates them. */
export const CHANGI_ROAD = "outlet_changi_road";
export const YISHUN = "outlet_yishun";
