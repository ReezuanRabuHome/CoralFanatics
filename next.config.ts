import type { NextConfig } from "next";
import { securityHeaders } from "./security-headers.mjs";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Mushrooms moved under Soft corals (owner, 30 Nov): the old page keeps working as a filter on the new one.
  async redirects() {
    return [{ source: "/corals/mushrooms", destination: "/corals/soft-corals?type=Mushrooms", permanent: true }];
  },
  // Security headers on production builds (dev tooling needs eval, so not in `next dev`).
  ...(process.env.NODE_ENV === "production" && {
    async headers() {
      return [{ source: "/:path*", headers: securityHeaders }];
    },
  }),
};

export default nextConfig;
