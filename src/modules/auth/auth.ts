import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { prisma } from "@/lib/db";
import { env } from "@/env";
import { checkLogin, clearFailures, clientIp, normaliseEmail, recordFailure } from "./rate-limit";

/** Endpoints that check a password or a second factor: limited, and refused for disabled users. */
const SIGN_IN = "/sign-in/email";
const SECOND_FACTOR = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];
const isLoginPath = (path?: string) => path === SIGN_IN || SECOND_FACTOR.includes(path ?? "");

type HookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** The user a pending two-factor sign-in belongs to (same lookup the two-factor plugin uses). */
async function pendingTwoFactorUser(ctx: HookCtx) {
  const cookieName = ctx.context.createAuthCookie("two_factor").name;
  const identifier = await ctx.getSignedCookie(cookieName, ctx.context.secret);
  if (!identifier) return null;
  const v = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return v ? ctx.context.internalAdapter.findUserById(v.value) : null;
}

async function loginEmail(ctx: HookCtx): Promise<string | undefined> {
  if (ctx.path === SIGN_IN) return normaliseEmail((ctx.body as { email?: string } | undefined)?.email);
  return normaliseEmail((await pendingTwoFactorUser(ctx))?.email);
}

/** The email resolved before the endpoint ran (a failed code can invalidate the pending sign-in). */
const resolvedEmail = new WeakMap<object, string | undefined>();

export const auth = betterAuth({
  appName: "Coral Fanatics",
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, maxPasswordLength: 128 },
  // 12 hours idle (refreshed at most hourly). The 7-day absolute limit is enforced in session.ts.
  session: { expiresIn: 60 * 60 * 12, updateAge: 60 * 60 },
  user: {
    additionalFields: {
      // input: false — never settable through Better Auth's own endpoints (e.g. /update-user).
      role: { type: "string", input: false, defaultValue: "STAFF" },
      status: { type: "string", input: false, defaultValue: "ACTIVE" },
      twoFactorRequired: { type: "boolean", input: false, defaultValue: false },
      grantedPermissions: { type: "string[]", input: false, defaultValue: [] },
      lastLoginAt: { type: "date", input: false, required: false },
    },
  },
  // Built-in limiter as a second layer; password and code endpoints use our limiter (rate-limit.ts) instead.
  rateLimit: { enabled: true, storage: "database", customRules: { [SIGN_IN]: false, "/two-factor/*": false } },
  advanced: { ipAddress: { ipAddressHeaders: ["x-forwarded-for", "x-real-ip"] } },
  plugins: [twoFactor({ issuer: "Coral Fanatics", backupCodeOptions: { amount: 10 } }), nextCookies()],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (!isLoginPath(ctx.path)) return;
      const ip = clientIp(ctx.headers);
      const email = await loginEmail(ctx);
      resolvedEmail.set(ctx.context, email);
      if ((await checkLogin(ip, email)).blocked) throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts. Try again in 15 minutes." });
      if (email) {
        const found = await ctx.context.internalAdapter.findUserByEmail(email);
        if ((found?.user as { status?: string } | undefined)?.status === "DISABLED") throw new APIError("FORBIDDEN", { message: "This account is disabled." });
      }
      const body = (ctx.body ?? {}) as Record<string, unknown>;
      // Normalised email; and no "trust this device", so two-factor is asked at every sign-in.
      return { context: { body: ctx.path === SIGN_IN ? { ...body, email } : { ...body, trustDevice: false } } };
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (!isLoginPath(ctx.path)) return;
      const ip = clientIp(ctx.headers);
      const returned = ctx.context.returned;
      if (isAPIError(returned)) {
        const email = resolvedEmail.has(ctx.context) ? resolvedEmail.get(ctx.context) : await loginEmail(ctx);
        if (returned.statusCode === 401) await recordFailure(ip, email, ctx.headers?.get("user-agent") ?? undefined);
        return;
      }
      const user = ctx.context.newSession?.user as { id: string; email: string; twoFactorEnabled?: boolean } | undefined;
      if (!user) return;
      // With two-factor on, the password step is not a completed sign-in: the code step is.
      // (This hook runs before the two-factor plugin swaps the response for its challenge.)
      if (ctx.path === SIGN_IN && user.twoFactorEnabled) return;
      await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await clearFailures(ip, user.email);
    }),
  },
});

export type AuthSession = typeof auth.$Infer.Session;
