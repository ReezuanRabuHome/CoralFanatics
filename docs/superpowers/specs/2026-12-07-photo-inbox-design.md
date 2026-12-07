# Photo inbox

**Status:** approach agreed with the developer on 7 Dec 2026, waiting for approval of this design. Photos only: video was considered and left for later (see "Not now").

## Why

The owner has hundreds of photos of corals and equipment already on his phone and computer. He wants to put them all on the site first, and only then turn them into items one by one. Today a photo can only be added while creating or editing one item, a person can hold at most 40 photos, and anything not used within 24 hours is deleted. That suits adding one item at a time, not this.

A spreadsheet import was built and then removed on 3 Dec. Nothing in this design uses a spreadsheet.

## What it is

A new admin page, **Photo inbox** (`/admin/inbox`), in the menu under Products.

1. **Upload many at once.** On a computer, drag a folder or a pile of files onto the page, or pick them. On a phone, "Add photos" opens the gallery with multi-select. Each file shows its own progress (waiting, uploading, ready, or what went wrong). Uploads run two at a time in the background while the page is open. A file the server is too busy for is retried on its own. Leaving the page stops the uploads that haven't started, and the page says so.
2. **One shared inbox for the shop.** Every person with permission sees the same photos, with who added each and when. The owner can upload on his phone and staff can name them later on the shop computer.
3. **Turn photos into items.** Tick one or several photos (several angles of the same piece), then choose:
   - **New coral or unique piece** opens the existing New coral page with those photos already in place, in the order ticked.
   - **New product** opens the existing new-product editor with those photos already in place.
   The forms, rules, IDs, prices, outlets and drafts are exactly the ones that exist today. Saving takes the photos out of the inbox. A **Save and next** button saves and goes straight back to the inbox. Up to 8 photos per item, as today.
4. **Delete** photos that won't be used (ticked, with a confirmation).
5. **Nothing in the inbox is public.** The shop never shows or serves an inbox photo. The admin sees them through a signed-in-only address.

## Rules

- **Who:** anyone with `catalog.edit` (Owner and Staff by default) may upload, use and delete inbox photos, the same permission as adding photos today. Every upload batch, use and delete writes an audit row.
- **Files:** the same as today: JPEG, PNG or WebP, up to 25 MB, at least 1,000 px on the long side, never recoloured or cropped (resize and re-encode only). iPhone photos picked through the browser normally arrive as JPEG.
- **No 24-hour deletion** for inbox photos: they stay until used or deleted. The inbox holds up to 2,000 photos. The existing per-person limit of 40 and the 24-hour clean-up stay for photos added inside the item forms.
- **Duplicates:** a file that is byte-for-byte the same as one already in the inbox is skipped, with "Already in the inbox".
- **Order:** oldest upload first, then file name, so photos of one piece taken together sit next to each other.
- **Phone layout:** a grid of three across, tap to tick, a bar at the bottom with the actions.
- **Server load:** processing stays one photo at a time with at most 4 waiting (the cap added on 3 Dec), so a 300-photo upload can't run the 2 GB server out of memory. It just takes a while.

## Approaches considered

1. **Photo inbox (chosen):** upload everything, then name from a shared list. Shows what still needs naming, groups several angles onto one item, and reuses the existing forms.
2. **One draft per photo:** pick many photos on the New coral page and get one blank draft each. Smaller to build, but can't put several angles on one piece, and fills the coral list with nameless drafts.
3. **Photo library:** upload to a library and pick from it inside the forms. Flexible, but nothing shows what is still unnamed.

## Not now

- **Video.** Clips would need converting on the server so every browser can play them, plus storage. Left for later at the developer's request (7 Dec).
- Adding inbox photos to an item that already exists. Possible later. For now, photos for an existing item are added in its editor as today.
- Reading names, species or dates from the files. Phone file names are like `IMG_4821.jpg`, so they carry nothing useful.

## Left to the builder

The table shape (a new inbox table or extending the existing upload table), the signed-in preview route, how the forms receive the ticked photos, and the tests, within the rules above and the project rules in CLAUDE.md.
