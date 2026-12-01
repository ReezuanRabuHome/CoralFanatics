import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

/**
 * scripts/scan-secrets.mjs (Phase 7 prep): a pattern scan of tracked files and, with --history, of every commit.
 * Each planted value is built at run time, so this file itself never holds one and the repo scan stays clean.
 */
const SCRIPT = resolve("scripts/scan-secrets.mjs");
const join_ = (...parts: string[]) => parts.join("");

// Fake values with the shape of real ones. None of them works anywhere.
const FAKE = {
  aws: join_("AKIA", "QX7R", "ZM2W", "PL4K", "T9VB"),
  awsSecret: join_("wJx9", "Q2rT", "/kL8", "mN3p", "R7vZ", "yB4c", "D6fG", "h1Jk", "5tUw", "E0aX"),
  resend: join_("re_", "Ab3dE", "fG7hJ", "k9LmN", "pQ2rS", "tUv"),
  stripe: join_("sk_", "live_", "4eC39HqLyjWDarjtT1zdp7dc"),
  hex: join_("9f86d081884c7d65", "9a2feaa0c55ad015", "a3bf4f1b2b0b822c", "d15d6c15b0f00a08"),
  pgPassword: join_("Vq8", "tR2", "mZx", "9Lp"),
  age: join_("AGE-SECRET-KEY-1", "QZ".repeat(29)),
  pem: join_("-----BEGIN ", "OPENSSH PRIVATE KEY", "-----"),
  // A random-looking token that isn't hex: upper and lower case and digits.
  token: join_("Zq7", "Lm2", "Xv9", "Rt4", "Pw8", "Kd3"),
};
const EXAMPLE_KEY = join_("AKIA", "IOSFODNN7", "EXAMPLE");

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.email=test@example.test", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};

/** A throwaway git repository holding the given files, all tracked. */
function repoWith(files: Record<string, string>): string {
  dir = mkdtempSync(join(tmpdir(), "scan-secrets-"));
  git(dir, "init", "-q");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "files");
  return dir;
}

const scan = (cwd: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

describe("scan-secrets", () => {
  test("finds a planted AWS key, names the file and line, and never prints the value", () => {
    const cwd = repoWith({ "config.txt": `region = ap-southeast-1\naccess = ${FAKE.aws}\n` });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    expect(r.out).toContain("config.txt:2");
    expect(r.out).toMatch(/AWS access key/);
    expect(r.out).not.toContain(FAKE.aws);
    expect(r.out).not.toContain(FAKE.aws.slice(4));
  });

  test("finds each kind of secret, all masked", () => {
    const cwd = repoWith({
      "a.ts": `const resend = "${FAKE.resend}";\nconst stripe = "${FAKE.stripe}";\n`,
      "b.env.sample": `HITPAY_WEBHOOK_SALT=${FAKE.hex}\n`,
      "c.yml": `url: postgresql://shop:${FAKE.pgPassword}@db.internal:5432/shop\n`,
      "d.txt": `${FAKE.pem}\nabc\n`,
      "e.txt": `${FAKE.age}\n`,
      "f.ini": `aws_secret_access_key = ${FAKE.awsSecret}\n`,
    });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    for (const where of ["a.ts:1", "a.ts:2", "b.env.sample:1", "c.yml:1", "d.txt:1", "e.txt:1", "f.ini:1"]) expect(r.out).toContain(where);
    for (const value of Object.values(FAKE)) expect(r.out).not.toContain(value);
  });

  test("a tracked .env file is a finding, whatever it holds", () => {
    const cwd = repoWith({ ".env": "NOTHING=here\n", ".env.example": "DATABASE_URL=\n", "db.env": "X=1\n", "db.env.example": "X=\n" });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^\s+\.env: .*tracked/m);
    expect(r.out).toMatch(/^\s+db\.env: .*tracked/m);
    expect(r.out).not.toMatch(/\.example: .*tracked/);
  });

  test("known test values and placeholders are allowed: AWS's documented example key, local dev passwords, templates", () => {
    const cwd = repoWith({
      "ok.txt": [
        join_("AKIA", "IOSFODNN7", "EXAMPLE"),
        "DATABASE_URL=postgresql://coralfanatics:coralfanatics@localhost:5432/coralfanatics",
        "# DATABASE_URL=postgresql://coralfanatics:<password>@db:5432/coralfanatics",
        "DATABASE_URL=postgresql://u:p@localhost:5432/db",
        "HITPAY_API_KEY=e2e-hitpay-key",
        "BETTER_AUTH_SECRET=",
        "R2_SECRET_ACCESS_KEY=${R2_SECRET_ACCESS_KEY}",
        "const key = process.env.HITPAY_API_KEY;",
        '"integrity": "sha512-q0Lr2F1Ns6dGD1Wf+A3sjwCcEbdmf2bNyovfuCoAbYzd7ytWw2tIbx3m0U5ypGzW3xVbpQPgn5ppdT2W6XyY5w=="',
      ].join("\n"),
    });
    const r = scan(cwd);
    expect(r.out).toContain("No secrets found");
    expect(r.status).toBe(0);
  });

  test("an AWS-style key other than the documented example is still found", () => {
    const cwd = repoWith({ "x.txt": `${join_("AKIA", "IOSFODNN7", "EXAMPLE")}\n${join_("AKIA", "IOSFODNN7", "EXAMPLF")}\n` });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    expect(r.out).toContain("x.txt:2");
    expect(r.out).not.toContain("x.txt:1");
  });

  test("--history finds a key that was committed and later removed", () => {
    const cwd = repoWith({ "keys.txt": `one\n${FAKE.aws}\n` });
    writeFileSync(join(cwd, "keys.txt"), "one\n");
    git(cwd, "commit", "-q", "-am", "remove the key");
    expect(scan(cwd).status).toBe(0);
    const r = scan(cwd, "--history");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/[0-9a-f]{7,} keys\.txt:2/);
    expect(r.out).not.toContain(FAKE.aws);
  });

  test("every match on a line is checked: an allowed value never hides a real one beside it", () => {
    const cwd = repoWith({
      "keys.txt": `keys: ${EXAMPLE_KEY} ${FAKE.aws}\n`,
      "urls.env.sample": `A=postgresql://coralfanatics:coralfanatics@localhost:5432/a B=postgresql://shop:${FAKE.pgPassword}@prod.internal/x\n`,
    });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/keys\.txt:1: AWS access key/);
    expect(r.out).toMatch(/urls\.env\.sample:1: database URL with a password/);
    expect(r.out).not.toContain(FAKE.aws);
    expect(r.out).not.toContain(FAKE.pgPassword);
  });

  test("a secret setting followed by a # comment is still found", () => {
    const cwd = repoWith({ "prod.env.sample": `HITPAY_API_KEY=${FAKE.token} # live key\n` });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    expect(r.out).toContain("prod.env.sample:1");
  });

  test("quoted secrets in JSON and code are found when the value looks random, not when it reads like words", () => {
    const cwd = repoWith({
      "config.json": `{\n  "HITPAY_API_KEY": "${FAKE.token}"\n}\n`,
      "salt.ts": `const salt = "${FAKE.token}";\nconst NEW_PASSWORD = "a-brand-new-password-9";\nprocess.env.HITPAY_API_KEY = "fake-api-key-for-customers";\n`,
    });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    expect(r.out).toContain("config.json:2");
    expect(r.out).toContain("salt.ts:1");
    expect(r.out).not.toContain("salt.ts:2");
    expect(r.out).not.toContain("salt.ts:3");
    expect(r.out).not.toContain(FAKE.token);
  });

  test("a file named like the allowlist is scanned like any other", () => {
    const cwd = repoWith({ "scan-secrets-allowlist.json": `[{ "value": "${FAKE.aws}", "reason": "planted" }]\n` });
    const r = scan(cwd);
    expect(r.status).toBe(1);
    expect(r.out).toContain("scan-secrets-allowlist.json:1");
  });

  test("--history reads an added line starting with '++ ' as a line, not a file header", () => {
    const cwd = repoWith({ "notes.txt": `one\n++ ${FAKE.aws}\n` });
    writeFileSync(join(cwd, "notes.txt"), "one\n");
    git(cwd, "commit", "-q", "-am", "remove");
    const r = scan(cwd, "--history");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/[0-9a-f]{7,} notes\.txt:2/);
  });

  test("--history scans what a merge commit itself adds", () => {
    const cwd = repoWith({ "a.txt": "a\n" });
    git(cwd, "checkout", "-q", "-b", "side");
    writeFileSync(join(cwd, "b.txt"), "b\n");
    git(cwd, "add", "b.txt");
    git(cwd, "commit", "-q", "-m", "side");
    git(cwd, "checkout", "-q", "-");
    git(cwd, "merge", "-q", "--no-ff", "--no-commit", "side");
    writeFileSync(join(cwd, "a.txt"), `a\n${FAKE.aws}\n`);
    git(cwd, "add", "a.txt");
    git(cwd, "commit", "-q", "-m", "merge side");
    writeFileSync(join(cwd, "a.txt"), "a\n");
    git(cwd, "commit", "-q", "-am", "remove");
    const r = scan(cwd, "--history");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/[0-9a-f]{7,} a\.txt:2/);
  });

  test("the repository's own tracked files pass", () => {
    const r = scan(process.cwd());
    expect(r.out).toContain("No secrets found");
    expect(r.status).toBe(0);
  }, 30_000);
});
