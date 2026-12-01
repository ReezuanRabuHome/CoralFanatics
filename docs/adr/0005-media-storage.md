# 0005: Photo storage and processing

**Status:** accepted, 30 Nov 2026 (Phase 3 Part 1; developer chose option A)

## Context
Corals are sold from their own photos, taken in the shop on a phone or iPad. The plan is Cloudflare R2 (Deliverable 9 §4), but there is no live server or R2 bucket until Phase 7, and the owner's sign-off comes from screenshots in this phase. Photos must never have their colours changed and must never keep location data.

## Decision
- **Storage interface** (`src/modules/media/storage.ts`: put, get, delete) with a local-folder driver (`MEDIA_DIR`, default `.media/`, gitignored), still the default.
- **Cloudflare R2** (added in Phase 7 prep, 1 Dec 2026): `MEDIA_DRIVER=r2` selects `src/modules/media/r2-storage.ts` behind the same interface, with `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (validated in `src/env.ts`, server only). It signs requests with `aws4fetch` (SigV4) and stores the bytes exactly as given, so the colour rule is unaffected. Production sets it (`deploy/.env.production.example`).
- **Upload flow:**
  - The browser asks `POST /api/uploads` for a one-time address. It is signed, valid for 10 minutes, tied to the signed-in user, and limited to the declared type and size.
  - The browser then sends the file with `PUT /api/uploads/<token>`, and the app processes it straight away. No background worker yet; that comes in Phase 5.
- **Holding area:** ready photos wait per user (`PendingUpload`) until a coral is saved, so a weak connection at the tank doesn't lose them and abandoned attempts don't use up coral IDs. Anything unattached is deleted after 24 hours.
- **Processing** (`sharp`):
  - JPEG, PNG or WebP, up to 25 MB. The header is checked before decoding, with a 50-megapixel limit.
  - Under 1000 px on the long edge is refused; under 2400 px gets a warning (the shop's own photos are 1254–2560 px).
  - Turned upright, converted to sRGB from the embedded profile, and resized to 2400/1600/1000/600/400 px wide (never enlarged) as WebP and JPEG.
  - A metadata-free full-size JPEG is kept as the original.
  - No crop, no colour adjustment, no EXIF or GPS in any stored file.
  - The storefront crops at display time.
- **Serving:** `GET /api/media/<key>` is for signed-in admin users only, with `Cache-Control: private`. Public serving comes with the storefront in Phase 4.

## Consequences
- Built: the R2 driver (tested against AWS's SigV4 examples and an in-process fake S3) and public serving at `/media/<key>` through Cloudflare's cache (Phase 4).
- Still needed at launch (`docs/launch-checklist.md`): the R2 photo bucket in the shop's Cloudflare account, a token limited to it, a real-bucket check, and a decision on purging Cloudflare's cache when a photo is deleted (the `afterDelete` hook in `r2-storage.ts` is a documented no-op).
- Tests prove the colour match, no EXIF or GPS, orientation, one-time addresses and the limits (`tests/integration/media.test.ts`).
