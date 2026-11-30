import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/** Server-side checks can't be left to the menu: every admin page and every server action guards itself. */

const walk = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)])) : [];

describe("guards", () => {
  test("every signed-in admin page calls requirePermission", () => {
    const pages = walk("src/app/admin/(app)").filter((f) => f.endsWith("page.tsx"));
    expect(pages.length).toBeGreaterThan(4);
    for (const page of pages) expect(readFileSync(page, "utf8"), page).toMatch(/await requirePermission\(/);
  });

  test("signed-in admin pages are server components (a client page can't check permissions)", () => {
    for (const page of walk("src/app/admin/(app)").filter((f) => f.endsWith("page.tsx"))) {
      expect(readFileSync(page, "utf8").trimStart().startsWith('"use client"'), page).toBe(false);
    }
  });

  test("every API route outside Better Auth's own uses apiActor (signed in and two-factor set up)", () => {
    const routes = walk("src/app/api").filter((f) => f.endsWith("route.ts") && !f.includes("/api/auth/"));
    expect(routes.length).toBeGreaterThan(0);
    for (const r of routes) {
      const src = readFileSync(r, "utf8");
      expect(src, r).toMatch(/await apiActor\(/);
      expect(src, r).not.toMatch(/getActor\(/);
    }
  });

  const actionFiles = walk("src/modules").filter((f) => f.endsWith("actions.ts"));

  test("every exported server action calls requireActor first", () => {
    expect(actionFiles.length).toBeGreaterThan(0);
    for (const file of actionFiles) {
      const src = readFileSync(file, "utf8");
      expect(src.startsWith('"use server"'), file).toBe(true);
      for (const body of src.split(/export async function /).slice(1)) {
        const name = body.slice(0, body.indexOf("("));
        expect(body.split("\n").slice(1, 3).join("\n"), `${file}: ${name}`).toContain("await requireActor()");
      }
    }
  });

  test("server actions export nothing but async functions", () => {
    for (const file of actionFiles) {
      const exports = readFileSync(file, "utf8").match(/^export .*/gm) ?? [];
      expect(
        exports.every((l) => l.startsWith("export async function ")),
        file,
      ).toBe(true);
    }
  });
});
