import { describe, expect, test } from "vitest";
import { isTestDatabaseUrl } from "../../scripts/test-db-guard";

describe("isTestDatabaseUrl", () => {
  test("accepts a database whose name ends in _test", () => {
    expect(isTestDatabaseUrl("postgresql://u:p@localhost:5432/coralfanatics_test")).toBe(true);
    expect(isTestDatabaseUrl("postgresql://u:p@localhost:5432/coralfanatics_test?schema=public")).toBe(true);
  });

  test("rejects the dev database", () => {
    expect(isTestDatabaseUrl("postgresql://u:p@localhost:5432/coralfanatics")).toBe(false);
  });

  test("rejects a URL that only mentions _test in its query string", () => {
    expect(isTestDatabaseUrl("postgresql://u:p@localhost:5432/coralfanatics?application_name=e2e_test")).toBe(false);
  });

  test("rejects garbage and empty values", () => {
    expect(isTestDatabaseUrl("")).toBe(false);
    expect(isTestDatabaseUrl(undefined)).toBe(false);
    expect(isTestDatabaseUrl("not a url")).toBe(false);
  });
});
