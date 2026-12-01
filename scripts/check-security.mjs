#!/usr/bin/env node
/**
 * Security checks on the production build's browser files (.next/static). Exits 1 on any failure.
 *   npm run build && npm run check:security
 *
 * 1. No source maps are published (they would expose readable source code).
 * 2. No real secrets in files sent to the browser: private keys, API keys, AWS keys, bearer tokens, database URLs,
 *    and the actual values of BETTER_AUTH_SECRET / DATABASE_URL / HITPAY_API_KEY / HITPAY_WEBHOOK_SALT / RESEND_API_KEY / R2_ACCESS_KEY_ID /
 *    R2_SECRET_ACCESS_KEY from the environment or .env.
 * 3. No .env files are tracked in git.
 *
 * Security headers are checked on live responses by the journey check
 * "Security headers are sent on pages" (tests/e2e/consumer-journeys.cjs).
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";

const STATIC = join(".next", "static");
let failed = 0;
const fail = (m) => {
  failed++;
  console.log(`✗ ${m}`);
};
const pass = (m) => console.log(`✓ ${m}`);
const report = (problems, ok, bad) => (problems.length ? fail(`${bad}: ${problems.slice(0, 3).join("; ")}`) : pass(ok));

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
if (!existsSync(STATIC)) {
  console.log("✗ .next/static not found: run npm run build first");
  process.exit(1);
}
const files = walk(STATIC);

report(
  files.filter((f) => f.endsWith(".map")),
  "no source maps published",
  "source maps published",
);

const secretPatterns = [
  [/-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, "private key"],
  [/\b(sk|rk|pk)_(live|test)_[0-9A-Za-z]{16,}/, "API key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key"],
  [/\bBearer\s+[A-Za-z0-9\-._~+/]{24,}/, "bearer token"],
  [/\b(postgres|postgresql|mysql):\/\/[^\s"']+:[^\s"']+@/, "database URL with password"],
];
// The real values of server-only settings (from the environment or .env) must never reach the browser.
try {
  process.loadEnvFile();
} catch {}
for (const name of [
  "BETTER_AUTH_SECRET",
  "DATABASE_URL",
  "DATABASE_URL_TEST",
  "HITPAY_API_KEY",
  "HITPAY_WEBHOOK_SALT",
  "RESEND_API_KEY",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
]) {
  const value = process.env[name];
  if (value && value.length >= 16) secretPatterns.push([new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `value of ${name}`]);
}
const hits = [];
for (const f of files.filter((f) => /\.(js|css|json|txt|html)$/.test(f))) {
  const s = readFileSync(f, "utf8");
  for (const [re, what] of secretPatterns) if (re.test(s)) hits.push(`${what} in ${f}`);
}
report(hits, "no secrets found in browser files", "possible secrets");

const envFiles = execSync("git ls-files", { encoding: "utf8" })
  .split("\n")
  .filter((f) => /(^|\/)\.env(\.|$)/.test(f) && !f.endsWith(".env.example"));
report(envFiles, "no .env files tracked in git", ".env files tracked in git");

console.log(failed ? `\n${failed} security check(s) failed` : "\nAll security checks pass");
process.exit(failed ? 1 : 0);
