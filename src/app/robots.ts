import type { MetadataRoute } from "next";
import { env } from "@/env";
import { robotsFor } from "@/modules/storefront/seo";

/** Read on every request, so the setting is the one in force when the server starts. */
export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  return robotsFor(env.SITE_INDEXABLE);
}
