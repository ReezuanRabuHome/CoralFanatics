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
