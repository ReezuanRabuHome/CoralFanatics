#!/usr/bin/env node
/**
 * Security checks on the static preview build (out/). Exits 1 on any failure.
 *   npm run build:preview && node scripts/check-security.mjs
 *
 * 1. No source maps are published (they would expose readable source code).
 * 2. No real secrets in published files (private keys, live/test API keys, AWS keys, bearer tokens).
 * 3. No .env files are tracked in git.
 * 4. out/_headers exists and sets the security headers on every path.
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";

const OUT = "out";
let failed = 0;
const fail = (m) => {
  failed++;
  console.log(`✗ ${m}`);
};
const pass = (m) => console.log(`✓ ${m}`);

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
if (!existsSync(OUT)) {
  console.log("✗ out/ not found: run npm run build:preview first");
  process.exit(1);
}
const files = walk(OUT);

const maps = files.filter((f) => f.endsWith(".map"));
maps.length ? fail(`source maps published: ${maps.slice(0, 3).join(", ")}`) : pass("no source maps published");

const secretPatterns = [
  [/-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, "private key"],
  [/\b(sk|rk|pk)_(live|test)_[0-9A-Za-z]{16,}/, "API key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key"],
  [/\bBearer\s+[A-Za-z0-9\-._~+/]{24,}/, "bearer token"],
  [/\b(postgres|postgresql|mysql):\/\/[^\s"']+:[^\s"']+@/, "database URL with password"],
];
const text = files.filter((f) => /\.(html|js|txt|json|css)$/.test(f));
const hits = [];
for (const f of text) {
  const s = readFileSync(f, "utf8");
  for (const [re, what] of secretPatterns) if (re.test(s)) hits.push(`${what} in ${f}`);
}
hits.length ? fail(`possible secrets: ${hits.slice(0, 3).join("; ")}`) : pass("no secrets found in published files");

const envFiles = execSync("git ls-files", { encoding: "utf8" })
  .split("\n")
  .filter((f) => /(^|\/)\.env(\.|$)/.test(f));
envFiles.length ? fail(`.env files tracked in git: ${envFiles.join(", ")}`) : pass("no .env files tracked in git");

const required = [
  ["Content-Security-Policy", /frame-ancestors 'none'/],
  ["Content-Security-Policy", /object-src 'none'/],
  ["Content-Security-Policy", /base-uri 'self'/],
  ["Strict-Transport-Security", /max-age=\d{7,}/],
  ["X-Content-Type-Options", /^nosniff$/],
  ["X-Frame-Options", /^DENY$/],
  ["Referrer-Policy", /^strict-origin-when-cross-origin$/],
  ["Permissions-Policy", /camera=\(\)/],
  ["Cross-Origin-Opener-Policy", /^same-origin$/],
  ["X-Robots-Tag", /noindex/],
];
const hf = join(OUT, "_headers");
if (!existsSync(hf)) {
  fail("out/_headers is missing (Cloudflare reads security headers from it)");
} else {
  const lines = readFileSync(hf, "utf8").split("\n");
  if (lines[0].trim() !== "/*") fail("out/_headers must start with a /* rule so headers apply to every path");
  const headers = {};
  for (const l of lines.slice(1)) {
    const m = l.match(/^\s+([^:]+):\s*(.+)$/);
    if (m) headers[m[1].trim().toLowerCase()] = m[2].trim();
  }
  for (const [name, re] of required) {
    const v = headers[name.toLowerCase()];
    v && re.test(v) ? pass(`${name} ok`) : fail(`${name} missing or weak: ${v ?? "(not set)"}`);
  }
}
console.log(failed ? `\n${failed} security check(s) failed` : "\nAll security checks pass");
process.exit(failed ? 1 : 0);
