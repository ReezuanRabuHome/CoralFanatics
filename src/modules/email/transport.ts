import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "@/env";
import { isEmailAddress } from "@/modules/store-details/rules";

/**
 * How an email leaves the server (Phase 5 spec, decision 8). `log` writes files for development and tests;
 * `resend` posts to Resend. Neither ever puts the API key, the recipient's full address or the body in a log line.
 */

export type EmailMessage = {
  /** The outbox row id: sent to Resend as the idempotency key, so a re-sent row can't deliver twice. */
  id: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  template: string;
  /** The order number, for file names and log lines. */
  order: string;
};

export interface EmailTransport {
  send(m: EmailMessage): Promise<void>;
}

/** A plain syntactic check (isEmailAddress, shared with the Store details form): one "@", something on each side, a dot in the domain, no spaces or angle brackets. */
export function isValidRecipient(to: string): boolean {
  return isEmailAddress(to);
}

const domainOf = (to: string) => to.slice(to.lastIndexOf("@") + 1);
const safeName = (s: string) => s.replace(/[^A-Za-z0-9-]/g, "_").slice(0, 60);

/** Writes `<dir>/<ISO timestamp>-<template>-<order>.html` and `.txt`, and logs one line. */
export function logTransport(opts: { dir?: string } = {}): EmailTransport {
  const dir = opts.dir ?? ".emails";
  return {
    async send(m) {
      mkdirSync(dir, { recursive: true });
      // Colons are legal on Linux and macOS but not on Windows, so the time uses dashes.
      const stem = `${new Date().toISOString().replace(/:/g, "-")}-${safeName(m.template)}-${safeName(m.order)}`;
      writeFileSync(join(dir, `${stem}.html`), m.html, "utf8");
      writeFileSync(join(dir, `${stem}.txt`), `Subject: ${m.subject}\nTo: ${m.to}\n\n${m.text}`, "utf8");
      console.info(`[email] ${m.template} for ${m.order} to ${domainOf(m.to)} written to ${dir}/${stem}`);
    },
  };
}

/** POSTs JSON to `<baseUrl>/emails` with a Bearer key and a 10 second timeout. A non-2xx answer throws with the status only. */
export function resendTransport(opts: { apiKey: string; from: string; baseUrl?: string; timeoutMs?: number }): EmailTransport {
  const base = (opts.baseUrl ?? "https://api.resend.com").replace(/\/+$/, "");
  return {
    async send(m) {
      const res = await fetch(`${base}/emails`, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json", "idempotency-key": m.id },
        body: JSON.stringify({ from: opts.from, to: [m.to], subject: m.subject, html: m.html, text: m.text }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
      // The answer's body is dropped: it could echo the request, and the status is all the outbox needs.
      await res.body?.cancel().catch(() => {});
      if (!res.ok) {
        const e = new Error(`Resend answered ${res.status}`);
        e.name = "EmailSendError";
        throw e;
      }
    },
  };
}

/**
 * One start-up line when a production worker would only write emails to files (a missing EMAIL_TRANSPORT line means
 * log). Null otherwise. Names the settings, never their values.
 */
export function logTransportWarning(nodeEnv: string | undefined, transport: string): string | null {
  return nodeEnv === "production" && transport === "log"
    ? "[worker] EMAIL_TRANSPORT is log in production: emails are written to .emails/ files, not sent. Set EMAIL_TRANSPORT=resend and RESEND_API_KEY to send them."
    : null;
}

export function transportFromEnv(): EmailTransport {
  if (env.EMAIL_TRANSPORT === "resend") return resendTransport({ apiKey: env.RESEND_API_KEY!, from: env.EMAIL_FROM });
  return logTransport();
}
