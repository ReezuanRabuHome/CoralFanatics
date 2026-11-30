#!/usr/bin/env node
/** Writes public/_headers (Cloudflare static assets) from security-headers.mjs. Run by build:preview. */
import { writeFileSync } from "node:fs";
import { securityHeaders } from "../security-headers.mjs";

const body = ["/*", ...securityHeaders.map((h) => `  ${h.key}: ${h.value}`), ""].join("\n");
writeFileSync(new URL("../public/_headers", import.meta.url), body);
console.log(`Wrote public/_headers (${securityHeaders.length} headers)`);
