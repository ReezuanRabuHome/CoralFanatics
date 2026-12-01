import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { prisma } from "@/lib/db";
import { env } from "@/env";
import { beginAttempt, clientIp, normaliseEmail, settleAttempt, type Attempt } from "./rate-limit";

export const MAX_SESSION_AGE_MS = 7 * 86_400_000;

const SIGN_IN = "/sign-in/email";
const ENABLE_TWO_FACTOR = "/two-factor/enable";
const SECOND_FACTOR = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];

/**
 * Deny by default: only the Better Auth endpoints the admin actually uses are reachable.
 * Everything else (update-user, change-password, get-totp-uri, generate-backup-codes, disable,
 * password-reset by email, social sign-in…) answers 404. Users change through our own server
 * actions, which check permissions and write the audit log.
 */
const OPEN_PATHS = new Set(["/ok", "/error", "/get-session", "/sign-out", SIGN_IN, ENABLE_TWO_FACTOR, ...SECOND_FACTOR]);

/** Endpoints that check a password or a code: limited per IP + email and per IP. */
const isPasswordOrCodePath = (path?: string) => path === SIGN_IN || path === ENABLE_TWO_FACTOR || SECOND_FACTOR.includes(path ?? "");

type HookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];
type SessionUser = { id: string; email: string; status?: string; twoFactorEnabled?: boolean };

/** The user a pending two-factor sign-in belongs to (same lookup the two-factor plugin uses). */
async function pendingTwoFactorUser(ctx: HookCtx) {
  const cookieName = ctx.context.createAuthCookie("two_factor").name;
  const identifier = await ctx.getSignedCookie(cookieName, ctx.context.secret);
  if (!identifier) return null;
  const v = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return v ? ctx.context.internalAdapter.findUserById(v.value) : null;
}

/** Attempts started in the before hook, settled in the after hook (same request context). */
const attempts = new WeakMap<object, Attempt>();

const refuse = (status: "TOO_MANY_REQUESTS" | "FORBIDDEN" | "UNAUTHORIZED" | "NOT_FOUND", message: string) => new APIError(status, { message });
/** Exactly what Better Auth answers for a wrong password or an unknown email. */
const WRONG_PASSWORD = () => new APIError("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });

export const auth = betterAuth({
  appName: "Coral Fanatics",
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, maxPasswordLength: 128 },
  // 12 hours idle (refreshed at most hourly). The 7-day absolute limit is enforced below and in session.ts.
  session: { expiresIn: 60 * 60 * 12, updateAge: 60 * 60 },
  user: {
    additionalFields: {
      // input: false — never settable through Better Auth's own endpoints.
      role: { type: "string", input: false, defaultValue: "STAFF" },
      status: { type: "string", input: false, defaultValue: "ACTIVE" },
      twoFactorRequired: { type: "boolean", input: false, defaultValue: false },
      grantedPermissions: { type: "string[]", input: false, defaultValue: [] },
      lastLoginAt: { type: "date", input: false, required: false },
    },
  },
  // Built-in limiter as a second layer; the password and code endpoints use our limiter (rate-limit.ts) instead.
  rateLimit: {
    enabled: true,
    storage: "database",
    customRules: Object.fromEntries([SIGN_IN, ENABLE_TWO_FACTOR, ...SECOND_FACTOR].map((p) => [p, false])),
  },
  advanced: { ipAddress: { ipAddressHeaders: env.TRUSTED_IP_HEADER ? [env.TRUSTED_IP_HEADER] : ["x-forwarded-for"] } },
  plugins: [twoFactor({ issuer: "Coral Fanatics", backupCodeOptions: { amount: 10 } }), nextCookies()],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (!OPEN_PATHS.has(ctx.path ?? "")) throw refuse("NOT_FOUND", "Not found");
      if (!isPasswordOrCodePath(ctx.path)) return;

      // A signed-in request (two-factor setup) must be from an active user with a session under 7 days old.
      const session = ctx.path === SIGN_IN ? null : await getSessionFromCtx(ctx);
      if (session) {
        const u = session.user as SessionUser;
        if (u.status !== "ACTIVE" || Date.now() - new Date(session.session.createdAt).getTime() > MAX_SESSION_AGE_MS)
          throw refuse("UNAUTHORIZED", "Your session has ended. Sign in again.");
      }
      if (ctx.path === ENABLE_TWO_FACTOR && !session) throw refuse("UNAUTHORIZED", "Sign in first.");

      const email =
        ctx.path === SIGN_IN
          ? normaliseEmail((ctx.body as { email?: string } | undefined)?.email)
          : normaliseEmail((session?.user as SessionUser | undefined)?.email ?? (await pendingTwoFactorUser(ctx))?.email);
      const ip = clientIp(ctx.headers);
      const started = await beginAttempt(ip, email, ctx.headers?.get("user-agent") ?? undefined);
      if (started.blocked) throw refuse("TOO_MANY_REQUESTS", "Too many attempts. Try again in 15 minutes.");

      if (email && ctx.path === SIGN_IN) {
        const found = await ctx.context.internalAdapter.findUserByEmail(email, { includeAccounts: true });
        const password = (ctx.body as { password?: unknown } | undefined)?.password;
        // Only a password Better Auth would check at all: an oversize or non-string one falls through to Better Auth,
        // which refuses it the same way for every email (and never makes a session).
        if ((found?.user as SessionUser | undefined)?.status === "DISABLED" && typeof password === "string" && password.length <= 128) {
          // Security review L3: only the right password learns that the account is disabled. A wrong one gets the
          // answer any wrong password (or unknown email) gets, after the same one password check, and counts as one.
          const hash = found!.accounts?.find((a) => a.providerId === "credential")?.password;
          const right = !!hash && (await ctx.context.password.verify({ hash, password }));
          await settleAttempt(started.attempt, right ? "void" : "failed");
          if (!right) throw WRONG_PASSWORD();
          throw refuse("FORBIDDEN", "This account is disabled.");
        }
      }
      attempts.set(ctx.context, started.attempt);
      const body = (ctx.body ?? {}) as Record<string, unknown>;
      // Normalised email; and no "trust this device", so two-factor is asked at every sign-in.
      return { context: { body: ctx.path === SIGN_IN ? { ...body, email } : { ...body, trustDevice: false } } };
    }),
    after: createAuthMiddleware(async (ctx) => {
      const attempt = attempts.get(ctx.context);
      if (!attempt) return;
      const returned = ctx.context.returned;
      if (isAPIError(returned)) {
        const wrongSecret = returned.statusCode === 401 || (returned.body as { code?: string } | undefined)?.code === "INVALID_PASSWORD";
        await settleAttempt(attempt, wrongSecret ? "failed" : "void");
        return;
      }
      if (ctx.path === ENABLE_TWO_FACTOR) return settleAttempt(attempt, "succeeded");
      const user = ctx.context.newSession?.user as SessionUser | undefined;
      // With two-factor on, the password step is not a completed sign-in: the code step is.
      // (This hook runs before the two-factor plugin swaps the response for its challenge.)
      if (!user || (ctx.path === SIGN_IN && user.twoFactorEnabled)) return settleAttempt(attempt, "void");
      await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await settleAttempt(attempt, "succeeded");
    }),
  },
});

export type AuthSession = typeof auth.$Infer.Session;
