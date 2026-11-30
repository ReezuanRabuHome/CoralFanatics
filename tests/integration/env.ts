import { isTestDatabaseUrl } from "../../scripts/test-db-guard";

/** Points every module at the test database. Refuses anything that doesn't look like a test database. */
export function pointAtTestDatabase(): string {
  try {
    process.loadEnvFile();
  } catch {}
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST is not set (see .env.example)");
  if (!isTestDatabaseUrl(url)) throw new Error("DATABASE_URL_TEST must point at a database whose name ends in _test");
  process.env.DATABASE_URL = url;
  (process.env as Record<string, string>).NODE_ENV = "test";
  return url;
}
