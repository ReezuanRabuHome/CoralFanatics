import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/** Files under `dir` (recursive) with a source extension. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("the storefront reads the database", () => {
  test("nothing under src/app/(store) or src/components imports the sample data", () => {
    const files = [...sources("src/app/(store)"), ...sources("src/components")];
    expect(files.length).toBeGreaterThan(20);
    const offenders = files.filter((f) => /from\s+["']@\/data\/sample["']|import\(\s*["']@\/data\/sample["']/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  test("the sample data file is gone, and nothing under src imports the seed's TEST data (the admin reads the database too)", () => {
    expect(existsSync(join("src", "data", "sample.ts"))).toBe(false);
    const sampleImport = new RegExp(["data", "sample"].join("/") + "|seed-data");
    const offenders = sources("src").filter((f) => sampleImport.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
