import { defineConfig, env } from "prisma/config";

// Prisma 7 no longer reads .env itself. Node's built-in loader does, when the file exists (CI sets real env vars).
try {
  process.loadEnvFile();
} catch {}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server prisma/seed.ts",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
