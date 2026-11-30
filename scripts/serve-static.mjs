#!/usr/bin/env node
/**
 * Serves the static preview export (npm run build:preview → out/) the way
 * Cloudflare does: trailing-slash folders resolve to index.html, and unknown
 * paths get 404.html with status 404 (Workers assets `not_found_handling: "404-page"`).
 *
 * Usage: node scripts/serve-static.mjs [dir=out] [port=4000]
 * No dependencies; for local checks only.
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(process.argv[2] ?? "out");
const port = Number(process.argv[3] ?? 4000);

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

async function isFile(p) {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Resolves a URL path to a file inside root, or null. */
async function resolvePath(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "");
  const base = join(root, clean);
  if (!base.startsWith(root)) return null;
  for (const candidate of [base, join(base, "index.html"), `${base}.html`]) {
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  const file = await resolvePath(pathname);
  if (file) {
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file));
    return;
  }
  const notFound = join(root, "404.html");
  res.writeHead(404, { "content-type": types[".html"] });
  res.end((await isFile(notFound)) ? await readFile(notFound) : "Not found");
}).listen(port, () => console.log(`Serving ${root} on http://localhost:${port}`));
