import { execSync } from "node:child_process";
import { pointAtTestDatabase } from "./env";

/**
 * Brings the test database up to date with every migration (non-destructive: `migrate deploy`).
 * Tests empty the tables they use with resetData(), only ever on a database named *_test.
 */
export default function setup() {
  pointAtTestDatabase();
  execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });
}
