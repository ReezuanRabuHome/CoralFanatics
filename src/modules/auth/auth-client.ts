"use client";
import { createAuthClient } from "better-auth/react";
import { twoFactorClient } from "better-auth/client/plugins";

/** Browser-side auth calls (sign-in, two-factor, sign-out). Authorisation is always re-checked on the server. */
export const authClient = createAuthClient({ plugins: [twoFactorClient()] });
