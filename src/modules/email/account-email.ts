/**
 * The shop's own security email: several failed sign-ins for one admin account (Deliverable 9 §3, security review
 * M2). The login limiter (src/modules/auth/rate-limit.ts) queues it in EmailOutbox for every active Owner, at most once
 * an hour per account; the worker sends it like the order emails. Pure: no database, no secrets, no "server-only".
 *
 * The payload carries the account's role and a masked address ("s***@example.com"), never the full address, the
 * addresses the attempts came from or anything typed.
 */

export const SIGN_IN_ALERT_TEMPLATE = "sign-in-alert";

export type SignInAlertPayload = {
  /** "Owner", "Developer" or "Staff". */
  role: string;
  /** The account's email, masked: first letter, "***", then the domain. */
  account: string;
  /** How many failed attempts set it off, within `minutes`. */
  failures: number;
  minutes: number;
  /** ISO timestamp of the block. */
  at: string;
};
