/**
 * The Photo inbox's limits and words, shared by the server and the inbox page (no server-only imports here).
 * Design: docs/superpowers/specs/2026-12-07-photo-inbox-design.md.
 */
export const MAX_INBOX = 2000;
export const ALREADY_IN_INBOX = "Already in the inbox.";
export const INBOX_FULL = "The inbox is full (2,000 photos). Turn some into items or delete some first.";
export const INBOX_TAKEN = "Someone has just used or deleted one of these photos. Go back to the photo inbox and tick them again.";
/** Photos per item, as in the forms (MAX_PHOTOS in attach.ts). */
export const PHOTOS_PER_ITEM = 8;
