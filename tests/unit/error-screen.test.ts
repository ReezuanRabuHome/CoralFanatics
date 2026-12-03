import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ErrorScreen, safeDigest } from "@/components/ErrorScreen";
import RootError from "@/app/error";
import StoreError from "@/app/(store)/error";
import AdminError from "@/app/admin/(app)/error";
import GlobalError from "@/app/global-error";
import { store } from "@/config/placeholders";

/**
 * The error pages (pre-launch polish, item 1): plain copy, Try again, a way home and the shop's contact, never the
 * error's message or stack. The digest shows only as a short reference. The journey (consumer-journeys, "A server
 * error") checks the real page from a production server.
 */
const SECRET = "connect ECONNREFUSED postgresql://coralfanatics:hunter2@db:5432/coralfanatics";
const thrown = () => Object.assign(new Error(SECRET), { digest: "2468013579" });
const noop = () => {};
const props = () => ({ error: thrown(), reset: noop, retry: noop });

const leaks = (html: string) => {
  for (const bit of [SECRET, "ECONNREFUSED", "hunter2", "postgresql", "at Object.", "Error:", ".ts:"]) expect(html).not.toContain(bit);
};

describe("the error pages", () => {
  test.each([
    ["src/app/error.tsx", RootError],
    ["src/app/(store)/error.tsx", StoreError],
    ["src/app/global-error.tsx", GlobalError],
  ])("%s: heading, Try again, the homepage, the shop's contact, the reference, and nothing of the error", (_, Page) => {
    const html = renderToStaticMarkup(createElement(Page, props()));
    expect(html).toContain("Something went wrong on our side");
    expect(html).toContain("Please try again in a moment.");
    expect(html).toMatch(/<button[^>]*class="btn btn-primary"[^>]*>Try again<\/button>/);
    expect(html).toContain('href="/"');
    expect(html).toContain(store.phone);
    expect(html).toContain(store.email);
    expect(html).toContain("Reference: 2468013579");
    leaks(html);
  });

  test("global-error brings its own document and the Deep sea surface", () => {
    const html = renderToStaticMarkup(createElement(GlobalError, props()));
    expect(html).toMatch(/^<html lang="en-SG">/);
    expect(html).toContain("<title>Something went wrong · Coral Fanatics</title>");
    expect(html).toContain("surface-actinic");
  });

  test("the admin's page leads back to the Overview, without the shop's contact", () => {
    const html = renderToStaticMarkup(createElement(AdminError, props()));
    expect(html).toContain('href="/admin"');
    expect(html).not.toContain(store.phone);
    expect(html).toContain("Reference: 2468013579");
    leaks(html);
  });

  test("an error from the browser (no digest) shows no reference and still not its message", () => {
    const html = renderToStaticMarkup(createElement(ErrorScreen, { error: new Error(SECRET), onRetry: noop }));
    expect(html).not.toContain("Reference");
    leaks(html);
  });

  test("a thrown value that isn't an Error is fine too", () => {
    const html = renderToStaticMarkup(createElement(ErrorScreen, { error: SECRET, onRetry: noop }));
    expect(html).toContain("Something went wrong on our side");
    leaks(html);
  });

  test("only a digest with the shape of one is shown", () => {
    expect(safeDigest({ digest: "2468013579" })).toBe("2468013579");
    expect(safeDigest({ digest: "abc123DEF" })).toBe("abc123DEF");
    for (const digest of [SECRET, "", "NEXT_REDIRECT;replace;/x", "<script>", "1".repeat(41), 42, null, undefined])
      expect(safeDigest({ digest }), String(digest)).toBeNull();
    expect(safeDigest(null)).toBeNull();
    expect(safeDigest("text")).toBeNull();
  });
});
