import { z } from "zod";

/**
 * Server environment, validated once. Fails fast with every invalid variable named
 * (values are never echoed, so secrets don't end up in logs).
 * Server-only: never import this from a client component.
 */
/** true/1/yes/on or false/0/no/off (any letter case); unset or empty means false. security-headers.mjs reads the same words. */
const flag = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const word = (v ?? "").trim().toLowerCase();
    if (["", "false", "0", "no", "off"].includes(word)) return false;
    if (["true", "1", "yes", "on"].includes(word)) return true;
    ctx.addIssue({ code: "custom", message: "must be true or false" });
    return z.NEVER;
  });

const base = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// or postgresql:// URL"),
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  BETTER_AUTH_URL: z.url("must be a full URL such as http://localhost:3000"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // Where photos are kept until Cloudflare R2 (Phase 7). Gitignored.
  MEDIA_DIR: z.string().min(1).default(".media"),
  // Whether search engines may index the shop. Off until launch: robots.txt, the X-Robots-Tag header and the page metadata all follow it.
  SITE_INDEXABLE: flag,
  // The one header holding the visitor's IP, set by the proxy in front (e.g. cf-connecting-ip behind Cloudflare).
  TRUSTED_IP_HEADER: z
    .string()
    .regex(/^[a-z0-9-]+$/, "must be a lower-case header name such as cf-connecting-ip")
    .optional(),
  // HitPay (Phase 5). The sandbox is the default; production sets https://api.hit-pay.com. Server-only.
  HITPAY_API_BASE: z.url("must be a full URL such as https://api.sandbox.hit-pay.com").default("https://api.sandbox.hit-pay.com"),
  // Optional so the shop still builds and runs without them; checkout refuses to start a payment when either is missing.
  HITPAY_API_KEY: z.string().min(1).optional(),
  HITPAY_WEBHOOK_SALT: z.string().min(1).optional(),
  // How long a basket holds its corals and stock while the customer pays.
  HOLD_MINUTES: z.coerce.number().int("must be a whole number").min(1, "must be between 1 and 60").max(60, "must be between 1 and 60").default(15),
  // "log" writes emails to the server log (dev, tests); "resend" sends them through Resend.
  EMAIL_TRANSPORT: z.enum(["log", "resend"]).default("log"),
  RESEND_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(3).default("Coral Fanatics <orders@example.invalid>"),
  // How often the background worker (npm run worker) releases expired holds and sends queued emails.
  WORKER_INTERVAL_SECONDS: z.coerce.number().int("must be a whole number").min(1, "must be at least 1").default(30),
});

const schema = base.refine((e) => e.EMAIL_TRANSPORT !== "resend" || !!e.RESEND_API_KEY, {
  path: ["RESEND_API_KEY"],
  message: "is required when EMAIL_TRANSPORT is resend",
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
