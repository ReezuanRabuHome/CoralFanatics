/**
 * WebKit aborts a background RSC fetch when the journey navigates, and Next.js then logs this console error
 * and falls back to a browser navigation. It is only ignored when the same page navigated within 1.5 s of it
 * (see strayLoadFailed in each journey file); anything else still fails the "No JavaScript errors" check.
 */
exports.RSC_FETCH_ABORTED = /^Failed to fetch RSC payload for http:\/\/localhost:3000\/\S+\. Falling back to browser navigation\. TypeError: Load failed$/;
