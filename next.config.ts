import type { NextConfig } from "next";

/**
 * STATIC_EXPORT=1 builds the prototype as plain files for the private preview on
 * Cloudflare Pages (npm run build:preview → out/). Without it, a normal Next.js
 * server build (used in development and, later, production on the VPS).
 */
const staticExport = process.env.STATIC_EXPORT === "1";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  ...(staticExport && {
    output: "export",
    trailingSlash: true,
    images: { loader: "custom", loaderFile: "./src/lib/image-loader.ts" },
  }),
};

export default nextConfig;
