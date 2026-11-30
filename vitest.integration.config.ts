import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Integration tests run against a real PostgreSQL test database (DATABASE_URL_TEST), one file at a time. */
export default defineConfig({
  resolve: { alias: { "@": src("./src"), "server-only": src("./tests/stubs/server-only.ts") } },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    globalSetup: ["tests/integration/global-setup.ts"],
    setupFiles: ["tests/integration/setup.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
