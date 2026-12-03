/**
 * WebKit aborts a background RSC fetch when the journey navigates, and Next.js then logs this console error
 * and falls back to a browser navigation. It is only ignored when the same page navigated within 1.5 s of it
 * (see strayLoadFailed in each journey file); anything else still fails the "No JavaScript errors" check.
 */
exports.RSC_FETCH_ABORTED = /^Failed to fetch RSC payload for http:\/\/localhost:3000\/\S+\. Falling back to browser navigation\. TypeError: Load failed$/;

/**
 * WebKit words a background fetch cut short by a navigation as "Fetch API cannot load <url> due to access control
 * checks." (and as a page error with the same text; the leading words and the scheme are optional because the engine
 * has worded it both ways). Same origin only (the app under test), and, like RSC_FETCH_ABORTED, only ignored when the
 * same page navigated within 1.5 s of it; a fetch to another origin, or one with no navigation near it, still fails.
 */
exports.FETCH_ABORTED_SAME_ORIGIN = /^(?:Fetch API cannot load )?(?:https?:)?\/{1,2}localhost:3000\/\S* due to access control checks\.?$/;

/**
 * The same aborted fetch as RSC_FETCH_ABORTED, caught by one of our own error.tsx boundaries (948a69b). When a
 * router.refresh() payload has started streaming and the journey then navigates or reloads, WebKit cuts the rest of
 * the body short and React throws "Load failed" while rendering the half-received tree. Before the app had its own
 * error pages, Next's built-in boundary reported that through reportError (a page error "Load failed", already
 * filtered); an explicit error.tsx makes Next log it with console.error instead, which WebKit prints as exactly
 * "TypeError: Load failed". Like the others, it is only ignored when the same page navigated within 1.5 s of it; a
 * stream that fails with no navigation near it still fails the "No JavaScript errors" check (and shows the error page).
 * Exact text only: Chromium words its own network failures "Failed to fetch" and adds a stack.
 */
exports.BOUNDARY_LOAD_FAILED = /^TypeError: Load failed$/;

/** A console error that is one of the navigation-aborted fetches above (still subject to the 1.5 s navigation check). */
exports.isNavigationAbortedFetch = (text) => exports.RSC_FETCH_ABORTED.test(text) || exports.BOUNDARY_LOAD_FAILED.test(text);
