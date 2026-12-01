import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseGuide, type GuideBlock } from "./markdown";

/** The guide's parts (each file's heading ids start with its name, so daily and owner never share one) the Help page shows: daily tasks for everyone, owner tasks for those with settings.manage. */
export type GuidePart = "daily" | "owner";

/**
 * The guide's markdown (docs/guide/<part>.md), parsed. The files ship with the server: next.config.ts traces them
 * into the standalone build for /admin/help, and .dockerignore lets docs/guide into the image build.
 */
export async function readGuide(part: GuidePart): Promise<GuideBlock[]> {
  return parseGuide(await readFile(join(process.cwd(), "docs", "guide", `${part}.md`), "utf8"), part);
}
