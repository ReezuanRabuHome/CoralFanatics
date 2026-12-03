/**
 * Writes docs/policies-draft.md, the owner's copy of the draft policies, from src/modules/policies/content.ts.
 * Run after editing the policy text: npm run policies:md. tests/unit/policies.test.ts fails when the file is stale.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { policiesMarkdown } from "../src/modules/policies/content";

const file = join(process.cwd(), "docs", "policies-draft.md");
writeFileSync(file, policiesMarkdown());
console.log(`Wrote ${file}`);
