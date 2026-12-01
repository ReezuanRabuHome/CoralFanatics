#!/usr/bin/env node
/**
 * A pattern-based secrets scan (Phase 7 prep; gitleaks isn't installed here). Exits 1 on any finding.
 *   npm run check:secrets                          tracked files, and new ones git doesn't ignore (git ls-files)
 *   node scripts/scan-secrets.mjs --history        also every line ever added in the history (git log -p --all)
 *
 * It looks for private keys (PEM, OpenSSH, age), AWS-style keys and secrets, Stripe-, Resend- and GitHub-style
 * tokens, long hex values next to "secret", "key", "salt" or "token", env-style secret settings with a value (a
 * trailing # comment allowed), quoted random-looking values next to such a name in JSON or code, postgres:// URLs
 * with a real-looking password, and tracked .env files. Every match on a line is checked, so an allowed value never
 * hides another beside it. A finding prints its file and line and what it looks like, never the value. Known test
 * values are allowed, by exact value only, in scripts/scan-secrets-allowlist.json, each with its reason (that file
 * is scanned too). The history scan reads every commit on every branch, merge commits as their change against
 * the first parent.
 *
 * What it can't see (a pattern scan, not gitleaks):
 * - a secret with no telling name or shape: a bare random string, or one split across lines or built in code;
 * - quoted values that read like words ("a-brand-new-password-9") or are shorter than 16 characters;
 * - postgres:// passwords under 8 characters, or holding < > $ { } * (taken as placeholders);
 * - binary files (images, fonts, spreadsheets, archives) and files git ignores;
 * - history that isn't in this clone (CI checks out the full history for --history).
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ALLOWLIST = join(dirname(fileURLToPath(import.meta.url)), "scan-secrets-allowlist.json");
const allowed = JSON.parse(readFileSync(ALLOWLIST, "utf8")).map((e) => e.value);

/** A password that is clearly not real: a template, a mask or an ALL_CAPS placeholder. */
const placeholder = (s) => /[<>${}*]/.test(s) || /^[A-Z_]+$/.test(s) || /^(x+|pass(word)?|secret|changeme|change-me)$/i.test(s);

/** A real-looking password: at least 8 characters and not a placeholder (`u:p` and the like are test values). */
const realPassword = (pw) => pw.length >= 8 && !placeholder(pw);

/** A value that looks random rather than written: 16+ characters mixing upper case, lower case and digits. */
const looksRandom = (v) => v.length >= 16 && /[a-z]/.test(v) && /[A-Z]/.test(v) && /[0-9]/.test(v) && !placeholder(v);

/** [what it looks like, pattern, capture group holding the secret (0 = the whole match), extra check]. */
const PATTERNS = [
  ["private key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/, 0],
  ["age secret key", /AGE-SECRET-KEY-1[0-9A-Z]{58}/, 0],
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 0],
  ["AWS secret key", /(?:aws_?secret_?access_?key|secret_?access_?key)["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/i, 1],
  ["Stripe-style key", /\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{16,}/, 0],
  ["Resend-style key", /\bre_(?=[A-Za-z0-9_]*[0-9])(?=[A-Za-z0-9_]*[A-Z])(?=[A-Za-z0-9_]*[a-z])[A-Za-z0-9_]{20,}/, 0],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 0],
  ["bearer token", /\bBearer\s+([A-Za-z0-9\-._~+/]{24,}=*)/, 1],
  ["hex secret", /(?:secret|key|salt|token)[A-Za-z0-9_]*["']?\s*[:=]\s*["'`]?([0-9a-fA-F]{32,})\b/i, 1],
  // A whole line that sets a secret, as in a .env file, a shell export or a YAML env block: `HITPAY_API_KEY=…`, `SALT: …`.
  [
    "secret setting with a value",
    /^\s*(?:- )?(?:export\s+)?[A-Z0-9_]*(?:SECRET|API_KEY|ACCESS_KEY|SALT|PASSWORD|TOKEN)[A-Z0-9_]*\s*[:=]\s*["']?([^\s"'#,()]{8,})["']?\s*(?:#.*)?$/,
    1,
    (v) => !placeholder(v),
  ],
  // A quoted value next to such a name in JSON or code: `"HITPAY_API_KEY": "…"`, `const salt = "…"`. Only random-looking ones.
  ["quoted secret", /(?:secret|api_?key|access_?key|salt|password|passwd|token)["'`]?\s*[:=]\s*["'`]([^"'`\s]{16,})["'`]/i, 1, looksRandom],
  ["database URL with a password", /\bpostgres(?:ql)?:\/\/([^\s:@/"'`]+:[^\s@/"'`]+)@/, 1, (v) => realPassword(v.slice(v.indexOf(":") + 1))],
];

/** Allowed values match exactly: a known test value never excuses anything longer that contains it. */
const isAllowed = (secret) => allowed.includes(secret);

/** The findings on one line of text: [{ kind, length }]. */
export function scanLine(line) {
  const found = [];
  for (const [kind, re, group, check] of PATTERNS) {
    for (const m of line.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      const secret = m[group] ?? m[0];
      if (check && !check(secret)) continue;
      if (isAllowed(secret)) continue;
      found.push({ kind, length: secret.length });
    }
  }
  return found;
}

const BINARY = /\.(png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|mp4|webm|mov|pdf|xlsx|zip|gz)$/i;
/** `.env`, `.env.production`, `db.env`, `backup.env`…: any settings file except a template (`*.example`). */
const isEnvFile = (path) => /(^|\/)([^/]*\.env|\.env\.[^/]*)$/.test(path) && !path.endsWith(".example");
const mask = (f) => `${f.kind} (${f.length} characters, hidden)`;

function scanTracked() {
  const out = [];
  const files = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .stdout.split("\0")
    .filter(Boolean);
  for (const path of files) {
    if (isEnvFile(path)) out.push(`${path}: .env file tracked in git (remove it: git rm --cached ${path})`);
    if (BINARY.test(path)) continue;
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    if (text.slice(0, 8000).includes("\0")) continue;
    text.split("\n").forEach((line, i) => {
      for (const f of scanLine(line)) out.push(`${path}:${i + 1}: ${mask(f)}`);
    });
  }
  return out;
}

/**
 * Every added line of every commit, with its commit, file and line number in that commit. Merge commits are read
 * as their change against the first parent, so what a merge itself adds (a conflict fix) is scanned once.
 * File headers (`--- a/…`, `+++ b/…`) only come between a `diff --git` line and the first `@@`, so an added line
 * whose text starts with "++ " is read as a line.
 */
async function scanHistory() {
  const out = [];
  const args = ["log", "-p", "--all", "--diff-merges=first-parent", "--no-color", "--no-ext-diff", "--format=commit %H"];
  const git = spawn("git", args, { stdio: ["ignore", "pipe", "inherit"] });
  let commit = "";
  let path = "";
  let lineNo = 0;
  let header = false;
  for await (const line of createInterface({ input: git.stdout, crlfDelay: Infinity })) {
    if (line.startsWith("commit ")) {
      commit = line.slice(7, 19);
      header = false;
    } else if (line.startsWith("diff --git ")) {
      header = true;
      path = "";
    } else if (header && line.startsWith("+++ ")) {
      path = line.startsWith("+++ b/") ? line.slice(6) : "";
      if (isEnvFile(path)) out.push(`${commit} ${path}: .env file committed`);
    } else if (line.startsWith("@@ ")) {
      header = false;
      lineNo = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    } else if (header) continue;
    else if (line.startsWith("+")) {
      if (path && !BINARY.test(path)) for (const f of scanLine(line.slice(1))) out.push(`${commit} ${path}:${lineNo}: ${mask(f)}`);
      lineNo++;
    } else if (line.startsWith(" ")) lineNo++;
  }
  await new Promise((resolve) => git.on("close", resolve));
  return out;
}

const history = process.argv.includes("--history");
const findings = scanTracked();
if (history) findings.push(...(await scanHistory()));
const scope = history ? "tracked files and the git history" : "tracked files";
if (findings.length) {
  console.log(`✗ Possible secrets in ${scope}:`);
  for (const f of [...new Set(findings)]) console.log(`  ${f}`);
  console.log(
    `\n${findings.length} finding(s). Remove the secret (and rotate it if it was real), or add a known test value to ${ALLOWLIST.replace(`${process.cwd()}/`, "")} with its reason.`,
  );
  process.exit(1);
}
console.log(`✓ No secrets found in ${scope}`);
