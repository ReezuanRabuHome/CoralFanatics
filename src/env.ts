import { z } from "zod";

/**
 * Server environment, validated once. Fails fast with every invalid variable named
 * (values are never echoed, so secrets don't end up in logs).
 * Server-only: never import this from a client component.
 */
const schema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// or postgresql:// URL"),
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  BETTER_AUTH_URL: z.url("must be a full URL such as http://localhost:3000"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // Where photos are kept until Cloudflare R2 (Phase 7). Gitignored.
  MEDIA_DIR: z.string().min(1).default(".media"),
  // The one header holding the visitor's IP, set by the proxy in front (e.g. cf-connecting-ip behind Cloudflare).
  TRUSTED_IP_HEADER: z
    .string()
    .regex(/^[a-z0-9-]+$/, "must be a lower-case header name such as cf-connecting-ip")
    .optional(),
});

export type Env = z.infer<typeof schema>;

export function parseEnv(raw: Record<string, string | undefined>): Env {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `- ${i.path.join(".")}: ${i.code === "invalid_type" ? "missing" : i.message}`);
  throw new Error(`Invalid environment variables:\n${lines.join("\n")}\nSee .env.example.`);
}

let cached: Env | undefined;

/** Parsed lazily on first use, so code that never touches the server env doesn't need it. */
export const env: Env = new Proxy({} as Env, {
  get(_, key: string) {
    cached ??= parseEnv(process.env);
    return cached[key as keyof Env];
  },
});
