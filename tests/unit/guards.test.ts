import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/** Server-side checks can't be left to the menu: every admin page and every server action guards itself. */

const walk = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)])) : [];

describe("guards", () => {
  test.todo("every admin page calls requirePermission (enabled in Task 11)");

  test("every exported server action calls requireActor first", () => {
    const src = readFileSync("src/modules/users/actions.ts", "utf8");
    expect(src.startsWith('"use server"')).toBe(true);
    const bodies = src.split(/export async function /).slice(1);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      const name = body.slice(0, body.indexOf("("));
      expect(body.split("\n").slice(1, 3).join("\n"), name).toContain("await requireActor()");
    }
  });

  test("server actions export nothing but async functions", () => {
    const src = readFileSync("src/modules/users/actions.ts", "utf8");
    const exports = src.match(/^export .*/gm) ?? [];
    expect(exports.every((l) => l.startsWith("export async function "))).toBe(true);
  });

  test("helper", () => expect(walk("src/app/admin").length).toBeGreaterThan(0));
});
