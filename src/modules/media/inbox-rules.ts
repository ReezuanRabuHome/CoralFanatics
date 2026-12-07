/**
 * The Photo inbox's limits and words, shared by the server and the inbox page (no server-only imports here).
 * Design: docs/superpowers/specs/2026-12-07-photo-inbox-design.md.
 */
export const MAX_INBOX = 2000;
/** The server's photo line is full (process.ts PHOTO_QUEUE_FULL): the inbox's uploads wait and try again by themselves. */
/** An upload address used after its 10 minutes (uploads.ts). The inbox's uploads ask for a new one. */
export const SLOT_EXPIRED = "This upload address has expired.";
export const SERVER_BUSY = "Too many photos are uploading at once. Please wait a moment and try again.";
export const ALREADY_IN_INBOX = "Already in the inbox.";
export const INBOX_FULL = "The inbox is full (2,000 photos). Turn some into items or delete some first.";
export const INBOX_TAKEN = "Someone has just used or deleted one of these photos. Go back to the photo inbox and tick them again.";
/** Photos per delete: each is several files to remove, and the request has to finish in good time. */
export const MAX_DELETE = 100;
/** Photos per item, as in the forms (MAX_PHOTOS in attach.ts). */
export const PHOTOS_PER_ITEM = 8;

/** Photos ticked in the inbox, as a form receives them, and how many of those ticked are no longer there. */
export type InboxPick = { photos: { uploadId: string; keyBase: string }[]; missing: number };

/** Read from the address (?inbox=id1,id2): at most PHOTOS_PER_ITEM ids, in the order ticked. */
export const inboxIdsFrom = (param: string | string[] | undefined): string[] =>
  typeof param === "string" ? param.split(",").filter(Boolean).slice(0, PHOTOS_PER_ITEM) : [];

/** The line shown when some ticked photos were used or deleted by someone else before the form opened. */
export const missingNote = (n: number) =>
  `${n === 1 ? "One photo you ticked is" : `${n} photos you ticked are`} no longer in the inbox. Someone else used or deleted ${n === 1 ? "it" : "them"}.`;
