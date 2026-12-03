import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// The journeys' browser-noise filters (tests/e2e/lib/noise.cjs). Each one only marks a console error as a
// navigation-aborted fetch; the journeys still fail it unless the same page navigated within 1.5 s of it.
const require = createRequire(import.meta.url);
const { isNavigationAbortedFetch, BOUNDARY_LOAD_FAILED, FETCH_ABORTED_SAME_ORIGIN } = require("../e2e/lib/noise.cjs") as {
  isNavigationAbortedFetch: (text: string) => boolean;
  BOUNDARY_LOAD_FAILED: RegExp;
  FETCH_ABORTED_SAME_ORIGIN: RegExp;
};

describe("navigation-aborted fetch noise", () => {
  it("knows Next's own RSC fallback message for a fetch WebKit cut short", () => {
    expect(
      isNavigationAbortedFetch(
        "Failed to fetch RSC payload for http://localhost:3000/admin/products/abc. Falling back to browser navigation. TypeError: Load failed",
      ),
    ).toBe(true);
  });

  it("knows the same abort when our error.tsx caught it: WebKit's exact console text", () => {
    // Next logs an error caught by an explicit error boundary with console.error(error) in production.
    expect(BOUNDARY_LOAD_FAILED.test("TypeError: Load failed")).toBe(true);
    expect(isNavigationAbortedFetch("TypeError: Load failed")).toBe(true);
  });

  it("leaves every other error to fail the journey", () => {
    for (const text of [
      "TypeError: Failed to fetch",
      "TypeError: Load failed\n    at Object.pull (<anonymous>:21:76)",
      "Error: TypeError: Load failed",
      "TypeError: Load failed for https://example.com/x",
      "TypeError: undefined is not an object (evaluating 'a.b')",
      "Failed to fetch RSC payload for https://example.com/x. Falling back to browser navigation. TypeError: Load failed",
    ])
      expect(isNavigationAbortedFetch(text), text).toBe(false);
  });

  it("only same-origin access-control aborts are noise", () => {
    expect(FETCH_ABORTED_SAME_ORIGIN.test("Fetch API cannot load http://localhost:3000/api/orders/CF-1/status due to access control checks.")).toBe(true);
    expect(FETCH_ABORTED_SAME_ORIGIN.test("Fetch API cannot load https://example.com/x due to access control checks.")).toBe(false);
  });
});
