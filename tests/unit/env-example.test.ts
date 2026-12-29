import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ENV_KEYS } from "@/env";

/**
 * The production setting files (templates in deploy/, no values). Each container and the backup get only their own:
 * - .env.production: the app and the worker, every setting src/env.ts reads, nothing else;
 * - db.env: the database container, its password only;
 * - backup.env: deploy/backup.sh on the host only, never a container;
 * - .env: what docker compose fills into the compose file (the image tag, the site's address, the origin pull switch).
 * A line is `KEY=value` or, for an optional setting left at its default, `# KEY=`.
 */
const setting = /^(# )?([A-Z][A-Z0-9_]*)=(.*)$/;
type Entry = { key: string; commented: boolean; value: string };

function read(file: string) {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  const entries: Entry[] = lines.flatMap((line) => {
    const m = setting.exec(line);
    return m ? [{ key: m[2]!, commented: !!m[1], value: m[3]! }] : [];
  });
  return { file, text, lines, entries, keys: entries.map((e) => e.key) };
}

const APP = read("deploy/.env.production.example");
const DB = read("deploy/db.env.example");
const BACKUP = read("deploy/backup.env.example");
const COMPOSE_VARS = read("deploy/.env.example");
const FILES = [APP, DB, BACKUP, COMPOSE_VARS];

/** src/env.ts settings that production never sets. */
const TEST_ONLY = ["R2_ENDPOINT"];
/** What deploy/backup.sh reads through `setting NAME`. */
const BACKUP_READS = [...readFileSync("deploy/backup.sh", "utf8").matchAll(/\bsetting ([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]!);
/** The only settings that carry a value in the templates: none of them is a secret. */
const FILLED: Record<string, string> = {
  NODE_ENV: "production",
  MEDIA_DRIVER: "r2",
  SITE_INDEXABLE: "false",
  HITPAY_API_BASE: "https://api.hit-pay.com",
  HOLD_MINUTES: "15",
  EMAIL_TRANSPORT: "resend",
  BACKUP_DIR: "/var/backups/coralfanatics",
};
const SECRETISH = /SECRET|KEY|SALT|PASSWORD|TOKEN|DATABASE_URL/;

/** Each compose service's env_file lines (the compose file is plain enough to read line by line). */
function envFilesByService(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let service = "";
  let inServices = false;
  for (const line of readFileSync("deploy/docker-compose.prod.yml", "utf8").split("\n")) {
    if (/^\S/.test(line)) inServices = line.startsWith("services:");
    const name = /^ {2}([a-z]+):\s*$/.exec(line);
    if (inServices && name) out[(service = name[1]!)] = [];
    const file = /^ {4}env_file:\s*(\S+)/.exec(line);
    if (inServices && service && file) out[service]!.push(file[1]!);
  }
  return out;
}

describe("deploy/.env.production.example (the app and the worker)", () => {
  test("lists every setting src/env.ts reads, except the test-only ones", () => {
    for (const key of ENV_KEYS.filter((k) => !TEST_ONLY.includes(k))) expect(APP.keys, key).toContain(key);
  });

  test("lists nothing else: no backup key, no database password", () => {
    for (const key of APP.keys) expect(ENV_KEYS, key).toContain(key);
    expect(APP.text).not.toMatch(/^#? ?(BACKUP_|POSTGRES_)/m);
  });

  test("fills in the production choices (live HitPay, real email, R2, not indexed)", () => {
    for (const key of Object.keys(FILLED).filter((k) => !k.startsWith("BACKUP_"))) expect(APP.entries.find((e) => e.key === key)?.value, key).toBe(FILLED[key]);
  });

  test("never mentions a test-only setting, even commented out", () => {
    for (const key of TEST_ONLY) for (const f of FILES) expect(f.text, f.file).not.toContain(key);
  });
});

describe("deploy/db.env.example (the database container)", () => {
  test("holds the database password only", () => {
    expect(DB.keys).toEqual(["POSTGRES_PASSWORD"]);
  });
});

describe("deploy/backup.env.example (backup.sh on the host)", () => {
  test("lists exactly what backup.sh reads, all of it backup settings", () => {
    expect(BACKUP_READS.length).toBeGreaterThan(3);
    expect([...BACKUP.keys].sort()).toEqual([...new Set(BACKUP_READS)].sort());
    for (const key of BACKUP.keys) expect(key, key).toMatch(/^BACKUP_/);
    expect(BACKUP.entries.find((e) => e.key === "BACKUP_DIR")?.value).toBe(FILLED.BACKUP_DIR);
  });

  test("backup.sh reads backup.env by default, never the app's file", () => {
    const script = readFileSync("deploy/backup.sh", "utf8");
    expect(script).toContain('ENV_FILE="${ENV_FILE:-$here/backup.env}"');
    expect(script).not.toContain(".env.production");
  });
});

describe("deploy/.env.example (compose's own variables)", () => {
  test("holds the image tag, the site's address and the origin pull switch only, with no defaults", () => {
    expect(COMPOSE_VARS.keys).toEqual(["CF_IMAGE_TAG", "CF_SITE_HOST", "CF_REDIRECT_HOSTS", "CF_ORIGIN_PULL"]);
    for (const e of COMPOSE_VARS.entries) expect(e.value, e.key).toBe("");
  });
});

describe("docker-compose.yml (development)", () => {
  test("publishes PostgreSQL on this computer only, never on every network it is on (security review L12)", () => {
    const ports = readFileSync("docker-compose.yml", "utf8").match(/^\s+- "[^"]*5432[^"]*"$/gm) ?? [];
    expect(ports.map((p) => p.trim())).toEqual(['- "127.0.0.1:5432:5432"']);
  });
});

describe("deploy/docker-compose.prod.yml", () => {
  test("each service gets only its own settings file, and no container gets the backup file", () => {
    const files = envFilesByService();
    expect(files).toEqual({ app: [".env.production"], worker: [".env.production"], db: ["db.env"], caddy: [] });
    // Not as an env_file, not mounted: only a comment may name it.
    const config = readFileSync("deploy/docker-compose.prod.yml", "utf8")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l));
    expect(config.join("\n")).not.toContain("backup.env");
  });

  test("one address for the whole site: Caddy, and the app's and worker's BETTER_AUTH_URL, come from CF_SITE_HOST (launch switch)", () => {
    const text = readFileSync("deploy/docker-compose.prod.yml", "utf8");
    // Set by compose, so the template leaves it commented out (a value there would be overridden anyway).
    expect(APP.entries.find((e) => e.key === "BETTER_AUTH_URL")).toEqual({ key: "BETTER_AUTH_URL", commented: true, value: "" });
    expect(text.match(/^ {6}BETTER_AUTH_URL: https:\/\/\$\{CF_SITE_HOST:\?[^}]+\}$/gm)?.length).toBe(2);
    expect(text).toMatch(/^ {6}CF_SITE_HOST: \$\{CF_SITE_HOST:\?[^}]+\}$/m);
    expect(text).toMatch(/^ {6}CF_REDIRECT_HOSTS: \$\{CF_REDIRECT_HOSTS:-\}$/m);
    const caddy = readFileSync("deploy/Caddyfile", "utf8");
    expect(caddy).toMatch(/^\{\$CF_SITE_HOST\} \{\$CF_REDIRECT_HOSTS\} \{$/m);
    expect(caddy).toContain("redir @otherHost https://{$CF_SITE_HOST}{uri} permanent");
    // No site address written into the file: the same file serves staging, then the live shop.
    expect(
      caddy
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n"),
    ).not.toContain("coralfanatics.com.sg");
  });

  test("never builds on the server, and refuses to start without an image tag", () => {
    const text = readFileSync("deploy/docker-compose.prod.yml", "utf8");
    expect(text).not.toMatch(/^\s+build:/m);
    expect(text.match(/\$\{CF_IMAGE_TAG:\?[^}]+\}/g)?.length).toBe(2);
  });
});

describe.each(FILES.map((f) => [f.file, f] as const))("%s", (_, f) => {
  test("each setting appears once and has a comment line just above it", () => {
    expect(new Set(f.keys).size).toBe(f.keys.length);
    for (const e of f.entries) {
      const i = f.lines.findIndex((l) => setting.exec(l)?.[2] === e.key);
      expect(f.lines[i - 1], `${e.key} needs a one-line comment above it`).toMatch(/^# (?![A-Z][A-Z0-9_]*=)\S/);
    }
  });

  test("holds no values except the non-secret production settings (a commented-out line may show its default)", () => {
    for (const e of f.entries) {
      if (e.key in FILLED) {
        expect(e.value, e.key).toBe(FILLED[e.key]);
        expect(e.commented, e.key).toBe(false);
      } else if (!e.commented || SECRETISH.test(e.key)) expect(e.value, `${e.key} must be left empty`).toBe("");
    }
  });
});
