"use client";

import { store } from "@/config/placeholders";

/**
 * What a visitor sees when a page fails on our side (src/app/error.tsx, global-error.tsx, the shop's and the admin's
 * error.tsx). Plain copy and a way on, never the error itself: no message, no stack. In production Next replaces a
 * server error's message with a generic one anyway, but an error thrown in the browser keeps its own, so nothing
 * here reads it. The digest (Next's hash of the server error, to find it in `dc logs app`) is shown small as a
 * reference, and only when it has the shape of one. No motion here (the 404 page has the Logo bubbles).
 */

/** Next's digest is a short run of digits (or letters and digits); anything else is not shown. */
export const safeDigest = (error: unknown): string | null => {
  const d = error && typeof error === "object" && "digest" in error ? (error as { digest?: unknown }).digest : undefined;
  return typeof d === "string" && /^[A-Za-z0-9]{1,40}$/.test(d) ? d : null;
};

/**
 * "call us on … or email …" with only the details that are confirmed. The code defaults read "to be confirmed" until the
 * developer changes them, and the Owner's saved details need the database, which an error page can't count on: null
 * then, and the page points to the home page's footer, which shows the saved details.
 */
export function shopContactLine(c: { phone: string; email: string }): string | null {
  const known = (v: string) => !/to be confirmed/i.test(v);
  const parts = [known(c.phone) && `call us on ${c.phone}`, known(c.email) && `email ${c.email}`].filter(Boolean);
  return parts.length ? parts.join(" or ") : null;
}

export type ErrorScreenProps = {
  error: unknown;
  /** Retries the failed part of the page (Next's `retry`, else `reset`). */
  onRetry: () => void;
  /** The shop's pages offer the homepage and the shop's contact; the admin offers the Overview. */
  variant?: "shop" | "admin";
};

export function ErrorScreen({ error, onRetry, variant = "shop" }: ErrorScreenProps) {
  const digest = safeDigest(error);
  const admin = variant === "admin";
  const contact = shopContactLine(store);
  return (
    <div data-error-screen="" className="mx-auto w-full max-w-[1200px] px-4 py-20 sm:px-6 md:py-28">
      <h1 className="t-section max-w-[18ch]">Something went wrong on our side</h1>
      <p className="t-sub mt-4 max-w-[40ch] text-fg-2">Please try again in a moment.</p>
      {!admin && (
        <p className="mt-4 max-w-[52ch] text-fg-2">
          {contact ? (
            `If it keeps happening, ${contact}.`
          ) : (
            <>
              If it keeps happening, let us know. Our contact details are at the bottom of the{" "}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full page load, in case the app itself is what failed */}
              <a href="/" className="underline hover:text-fg">
                home page
              </a>
              .
            </>
          )}
        </p>
      )}
      <div className="mt-8 flex flex-wrap items-center gap-4">
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          Try again
        </button>
        {/* A plain link: a full page load, in case the app itself is what failed. */}
        <a href={admin ? "/admin" : "/"} className="btn btn-quiet">
          {admin ? "Go to the Overview" : "Go to the homepage"}
        </a>
      </div>
      {digest && <p className="t-small mt-10 text-fg-2">Reference: {digest}</p>}
    </div>
  );
}
