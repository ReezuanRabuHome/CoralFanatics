import type { NextConfig } from "next";
import { isIndexable, privateRobotsHeader, securityHeaders } from "./security-headers.mjs";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The production image (Dockerfile) runs .next/standalone/server.js: only the files the server needs, no dev
  // dependencies. `npm start` (next start) still serves the same build for the journeys; it prints a warning about it.
  output: "standalone",
  // The Help page reads the training guide's markdown at run time: ship it with the standalone server.
  outputFileTracingIncludes: { "/admin/help": ["./docs/guide/*.md"] },
  // Mushrooms moved under Soft corals (owner, 30 Nov): the old page keeps working as a filter on the new one.
  async redirects() {
    return [{ source: "/corals/mushrooms", destination: "/corals/soft-corals?type=Mushrooms", permanent: true }];
  },
  // Security headers on production builds (dev tooling needs eval, so not in `next dev`).
  ...(process.env.NODE_ENV === "production" && {
    async headers() {
      return [
        { source: "/:path*", headers: securityHeaders },
        // When the shop is indexable the global header is gone, but these never are indexed.
        ...(isIndexable(process.env.SITE_INDEXABLE)
          ? ["/admin/:path*", "/api/:path*", "/checkout/:path*", "/order-lookup/:path*"].map((source) => ({ source, headers: [privateRobotsHeader] }))
          : []),
      ];
    },
  }),
};

export default nextConfig;
