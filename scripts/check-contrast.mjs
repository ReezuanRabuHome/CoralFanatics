#!/usr/bin/env node
/**
 * Checks WCAG contrast for the storefront's semantic colour tokens in both
 * surface scopes (.surface-actinic and .surface-reading) in src/app/globals.css.
 * Exits 1 if any pair falls below its minimum.  Usage: node scripts/check-contrast.mjs
 */
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

const pairs = [
  ["fg", "surface", 4.5],
  ["fg", "surface-2", 4.5],
  ["fg-2", "surface", 4.5],
  ["fg-2", "surface-2", 4.5],
  ["link", "surface", 4.5],
  ["link", "surface-2", 4.5],
  ["accent-fg", "accent", 4.5],
  ["fg-3", "surface", 3],
  ["warn", "surface", 3],
  ["gold-text", "surface", 4.5],
  ["gold-text", "surface-2", 4.5],
  ["field", "surface-2", 3],
  ["attention", "surface", 4.5],
  ["attention", "surface-2", 4.5],
  ["danger-fg", "danger", 4.5],
  ["danger", "surface-2", 3],
];

function block(selector) {
  const m = css.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`no ${selector} block in globals.css`);
  const vars = {};
  for (const [, name, hex] of m[1].matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)) vars[name] = hex;
  return vars;
}
function lum(hex) {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

let failed = 0;
for (const scope of [".surface-actinic", ".surface-reading"]) {
  const v = block(scope);
  for (const [fg, bg, min] of pairs) {
    if (!v[fg] || !v[bg]) {
      console.log(`✗ ${scope} missing --color-${v[fg] ? bg : fg}`);
      failed++;
      continue;
    }
    const r = ratio(v[fg], v[bg]);
    const ok = r >= min;
    if (!ok) failed++;
    console.log(`${ok ? "✓" : "✗"} ${scope} ${fg} on ${bg}: ${r.toFixed(2)}:1 (min ${min})`);
  }
}
console.log(failed ? `\n${failed} contrast failures` : "\nAll contrast pairs pass");
process.exit(failed ? 1 : 0);
