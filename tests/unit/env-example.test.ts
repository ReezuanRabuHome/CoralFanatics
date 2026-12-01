import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ENV_KEYS } from "@/env";

/**
 * deploy/.env.production.example lists every setting the server reads (src/env.ts), so the two can't drift apart.
 * A line is `KEY=value` or, for an optional setting left at its default, `# KEY=`.
 */
const FILE = "deploy/.env.production.example";
const text = readFileSync(FILE, "utf8");
const lines = text.split("\n");
const setting = /^(# )?([A-Z][A-Z0-9_]*)=(.*)$/;
const entries = lines.flatMap((line) => {
  const m = setting.exec(line);
  return m ? [{ key: m[2]!, commented: !!m[1], value: m[3]! }] : [];
});
const keys = entries.map((e) => e.key);

/** src/env.ts settings that production never sets. */
const TEST_ONLY = ["R2_ENDPOINT"];
/** Settings read outside src/env.ts: the database container and deploy/backup.sh. */
const DEPLOY_ONLY = ["POSTGRES_PASSWORD", "BACKUP_AGE_RECIPIENT", "BACKUP_DIR", "BACKUP_R2_BUCKET", "BACKUP_R2_ACCESS_KEY_ID", "BACKUP_R2_SECRET_ACCESS_KEY"];
/** The only settings that carry a value in the example: none of them is a secret. */
const FILLED: Record<string, string> = {
  NODE_ENV: "production",
  BETTER_AUTH_URL: "https://coralfanatics.com.sg",
  MEDIA_DRIVER: "r2",
  SITE_INDEXABLE: "false",
  HITPAY_API_BASE: "https://api.hit-pay.com",
  HOLD_MINUTES: "15",
  EMAIL_TRANSPORT: "resend",
  BACKUP_DIR: "/var/backups/coralfanatics",
};

describe(FILE, () => {
  test("lists every setting src/env.ts reads, except the test-only ones", () => {
    for (const key of ENV_KEYS.filter((k) => !TEST_ONLY.includes(k))) expect(keys, key).toContain(key);
  });

  test("lists nothing src/env.ts or the deploy scripts don't read", () => {
    for (const key of keys) expect([...ENV_KEYS, ...DEPLOY_ONLY], key).toContain(key);
  });

  test("never mentions a test-only setting, even commented out", () => {
    for (const key of TEST_ONLY) expect(text).not.toContain(key);
  });

  test("each setting appears once and has a comment line just above it", () => {
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of entries) {
      const i = lines.findIndex((l) => setting.exec(l)?.[2] === e.key);
      expect(lines[i - 1], `${e.key} needs a one-line comment above it`).toMatch(/^# (?![A-Z][A-Z0-9_]*=)\S/);
    }
  });

  test("holds no values except the non-secret production settings (a commented-out line may show its default)", () => {
    for (const e of entries) {
      if (e.key in FILLED) expect(e.value, e.key).toBe(FILLED[e.key]);
      else if (!e.commented || /SECRET|KEY|SALT|PASSWORD|TOKEN|DATABASE_URL/.test(e.key)) expect(e.value, `${e.key} must be left empty`).toBe("");
    }
    for (const key of Object.keys(FILLED)) expect(entries.find((e) => e.key === key)?.commented, key).toBe(false);
  });
});
