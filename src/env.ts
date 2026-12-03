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
  // Where photos are kept: "local" (a folder, MEDIA_DIR, the default) or "r2" (Cloudflare R2, the R2_* settings below).
  MEDIA_DRIVER: z.enum(["local", "r2"]).default("local"),
  // The local folder for photos (MEDIA_DRIVER=local). Gitignored.
  MEDIA_DIR: z.string().min(1).default(".media"),
  // Cloudflare R2 (MEDIA_DRIVER=r2). Server-only: never expose these to the browser. All four are required with r2.
  // The account ID and bucket go into the storage address, so only plain names are accepted.
  R2_ACCOUNT_ID: z
    .string()
    .regex(/^[A-Za-z0-9]+$/, "must be the Cloudflare account ID (letters and digits only)")
    .optional(),
  R2_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "must be an R2 bucket name (3 to 63 lower-case letters, digits or hyphens)")
    .optional(),
  R2_ACCESS_KEY_ID: z.string().min(1).optional(),
  R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // Test-only: points the R2 driver at a stand-in server. Production leaves it unset (https://<account>.r2.cloudflarestorage.com).
  R2_ENDPOINT: z.url("must be a full URL such as http://127.0.0.1:9000").optional(),
  // Whether search engines may index the shop. Off until launch: robots.txt, the X-Robots-Tag header and the page metadata all follow it.
  SITE_INDEXABLE: flag,
  // The one header holding the visitor's IP. Production leaves it unset (Caddy sends the visitor in X-Forwarded-For):
  // a header set here is believed from anyone who can reach the server directly.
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
  // Cloudflare Web Analytics (optional, free, no cookies): the site token from Cloudflare (Analytics & Logs > Web Analytics).
  // A public token: it is written into the shop's pages. Set it when the image is built too (the CSP allows the beacon then).
  CF_ANALYTICS_TOKEN: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{16,64}$/, "must be the Cloudflare Web Analytics token (16 to 64 letters and digits)")
    .optional(),
  // How often the background worker (npm run worker) releases expired holds and sends queued emails.
  WORKER_INTERVAL_SECONDS: z.coerce.number().int("must be a whole number").min(1, "must be at least 1").default(30),
});

const R2_REQUIRED = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;

/** HitPay's live API. Development, CI and the journeys use the sandbox or the fake (http://localhost:4010). */
const isLiveHitPay = (base: string) => URL.canParse(base) && new URL(base).hostname === "api.hit-pay.com";

const schema = base
  .refine((e) => e.EMAIL_TRANSPORT !== "resend" || !!e.RESEND_API_KEY, {
    path: ["RESEND_API_KEY"],
    message: "is required when EMAIL_TRANSPORT is resend",
  })
  // Real email needs the shop's own sender: Resend refuses the example.invalid default, so every email would fail.
  .refine((e) => e.EMAIL_TRANSPORT !== "resend" || !/@example\.invalid>?\s*$/i.test(e.EMAIL_FROM), {
    path: ["EMAIL_FROM"],
    message: "must be the shop's own sending address when EMAIL_TRANSPORT is resend (not the example.invalid default)",
  })
  // Live payments need both: without the key checkout refuses every payment, without the salt every webhook is refused.
  .superRefine((e, ctx) => {
    if (!isLiveHitPay(e.HITPAY_API_BASE)) return;
    for (const name of ["HITPAY_API_KEY", "HITPAY_WEBHOOK_SALT"] as const)
      if (!e[name]) ctx.addIssue({ code: "custom", path: [name], message: "is required with the live HitPay API (HITPAY_API_BASE=https://api.hit-pay.com)" });
  })
  .superRefine((e, ctx) => {
    if (e.MEDIA_DRIVER !== "r2") return;
    for (const name of R2_REQUIRED) if (!e[name]) ctx.addIssue({ code: "custom", path: [name], message: "is required when MEDIA_DRIVER is r2" });
  });

export type Env = z.infer<typeof schema>;

/** Every setting the schema reads. deploy/.env.production.example must list them all (tests/unit/env-example.test.ts). */
export const ENV_KEYS = Object.keys(base.shape) as (keyof z.infer<typeof base>)[];

/**
 * Settings whose default is the development choice (emails only logged, HitPay's sandbox). In production a blank
 * line for one of them is refused rather than quietly meaning that default. Left out altogether they still take it:
 * `next build`, CI and the journeys run in production mode without setting them, so a missing-in-production rule
 * would break those. A blank line is what a half-filled deploy/.env.production looks like.
 */
const NO_BLANK_IN_PRODUCTION = {
  EMAIL_TRANSPORT: "resend (or log to send no email)",
  HITPAY_API_BASE: "https://api.hit-pay.com (or the sandbox, https://api.sandbox.hit-pay.com)",
} as const;

export function parseEnv(raw: Record<string, string | undefined>): Env {
  // An empty value means "not set": Docker's env_file turns a blank `KEY=` line into "", which would otherwise fail
  // an optional setting's rule. Optional settings then take their default; required ones are named as missing.
  const set = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ""));
  const result = schema.safeParse(set);
  const lines = result.success ? [] : result.error.issues.map((i) => `- ${i.path.join(".")}: ${i.code === "invalid_type" ? "missing" : i.message}`);
  if ((set.NODE_ENV ?? "development") === "production")
    for (const [name, choices] of Object.entries(NO_BLANK_IN_PRODUCTION))
      if (raw[name] === "") lines.push(`- ${name}: is empty: set ${choices}, or remove the line`);
  if (result.success && !lines.length) return result.data;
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
