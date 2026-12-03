# Decisions and deferred items from the overnight run

Every decision I made on your behalf ("Ruling") and every small finding I chose not to fix ("deferred"), copied from the working ledgers, phase by phase. Each ruling says what it costs if it was the wrong call. Nothing here is hidden elsewhere: this is the complete list.

Totals: 127 decisions, 114 deferred small findings.

## Phase 3 Part 2: counted products and stock

### Decisions (26)

1. Setup: Ruling: no separate worktree; work on claude/magical-mayer-s0l9n4 (dedicated work branch) — cost if wrong: none.
2. Setup: Ruling: switched from inline to subagent-driven (developer asleep, said "continue without asking"; the plan is 10 tasks and later phases follow, so inline would run late tasks on a compacted context) — cost if wrong: more tokens.
3. | T5 self | journey "on the stock page, the product's two sizes show their opening stock" needs T8's stock page | CONFLICT → Ruling below |
4. Pre-flight: Ruling: T5's journey checks the opening stock on the product page's size rows (stock shown per size there); the stock-page check belongs to T8 — the stock page doesn't exist until T8 — cost if wrong: none.
5. Pre-flight: Ruling: variant "options" (spec "sizes and options") are carried by the size name (e.g. "Small / captive bred"); optionValues JSON stays unused — keeps the editor simple for the shop — cost if wrong: a later options matrix needs a migration-free UI change.
6. Task 1: Ruling: worker commits keep the worker's own model in the Co-Authored-By trailer (accurate authorship) — cost if wrong: cosmetic.
7. Task 2: Ruling: P3 test (fix 5) passed before any change — sharp already converts through the embedded profile; kept as coverage (worker verified the test input is really P3-tagged) — cost if wrong: none.
8. Task 2: Ruling: the existing catalog test "changes are audited" now saves a real change (a no-op save no longer writes history, per fix 4) — cost if wrong: none.
9. Task 3: Ruling: reviewer ⚠️ "no backfill of firstPublishedAt" is real for any database with published products — Task 4 adds a small migration `backfill_first_published` (UPDATE … SET firstPublishedAt = publishedAt WHERE status='PUBLISHED' AND firstPublishedAt IS NULL) — cost if wrong: none (production is empty today).
10. Task 3: Ruling: reviewer ⚠️ tests/integration/livestock.test.ts deletes ALL movements in one test — fragile once counted-stock movements exist in that test's data; carried to Task 4 (scope that deleteMany to specimen movements) — cost if wrong: a later test failure.
11. Task 4: Ruling: switching a counted product to unique (SPECIMEN) is only meaningful for livestock in a coded Fish/Invertebrates category — Task 5's editor shows the switch only for livestock products; Task 9 makes setInventoryModel refuse SPECIMEN unless the category (or an ancestor) has an ID code — cost if wrong: none.
12. Task 4: Ruling: setInventoryModel to SPECIMEN only from DRAFT or ARCHIVED (+ catalog.publish if ever published); coded-category check comes in Task 9 — cost if wrong: none.
13. Task 6: Ruling: Task 6 creates src/modules/inventory/stock.ts with stockState + product roll-up (needed for the list's stock filter); Task 7 extends the same file with ADJUST_REASONS instead of creating it — cost if wrong: none.
14. Task 5: CI 7df5148 failed products journeys on Chromium (Add size click lost before hydration on slow runner; later checks cascade) — Ruling: handed to the Task 6 worker (same file in flight) to add a hydration-ready signal or bounded click retry; CI on Task 6's commit is the check — cost if wrong: another CI round.
15. Task 6: Ruling: re-graded reviewer Minor #1 (bulk bar stuck on unexpected error) to Important — the person using it gets a frozen screen with no message — and Minor #4 (list page lacks the hydration marker) to Important — the dispatch asked for it on every client page journeys click first — cost if wrong: one extra fix round.
16. Task 6: Ruling: the CI-only first-journey failure's root cause is unproven; journeys now print page state on failure — if CI still fails, the next fix uses the printed state — cost if wrong: another CI round.
17. Task 7: Ruling: carry Task 4 minor (SKU lock relies on the product row lock) — every stock write in Task 7 first takes `SELECT … FROM "Product" WHERE id = <variant's product> FOR SHARE` so updateProduct's SKU-lock check (product FOR UPDATE) can't race a first movement — cost if wrong: none.
18. Task 7: Ruling: re-graded reviewer Minor #3 (no server-side counted-product check) to Important (project rule: never rely on the UI) and Minor #1/#2 wording ("1 are…", "Only 0 available" for a deleted size) to Important (user-facing copy) — cost if wrong: a slightly longer fix round.
19. Process: Ruling: never run two workers that use the test DB at once (they share coralfanatics_test and cause false failures) — cost if wrong: wasted runs.
20. CI d579398: Chromium all green (products 12/12 — duplicate-id fix confirmed); WebKit products 11/12: pageerror 'Load failed' on products list during bulk publish (WebKit fetch abort on navigation) — Ruling: handed to Task 8 worker (same file): ignore 'Load failed' only when the same page navigated within 1.5 s; fix our code if it's an uncaught fetch — cost if wrong: hides a real fetch failure that coincides with navigation.
21. Task 8: Ruling: dialog title padding next to the larger close button (reviewer Minor #1) is a one-liner carried into Task 9 (pr-12 on the dialog title) — cost if wrong: none.
22. CI a08f1c5: all green on Chromium and WebKit except WebKit products 18/19 — console error 'Failed to fetch RSC payload … Falling back to browser navigation. TypeError: Load failed' within 1 s of a navigation (Next fetch aborted by the journey's navigation). Ruling: extend the narrow navigation-abort rule to this exact message, handed to the Task 9 worker (journey files in flight) — cost if wrong: hides a real RSC failure that coincides with navigation.
23. Task 9: Ruling: re-graded reviewer Minor #1 (coral-only wording now shown for fish) and Minor #2 (misleading "Give Pumps an ID code" message) to Important — wrong words in front of staff — cost if wrong: slightly longer fix round.
24. Final: Ruling: one fix wave covers all 4 Important, the 3 fix-before deferred items, the 3 recommended-now items, and the cheap Minors (codeForSpecies lock, SKU from new name, low-stock summary counts drafts, upload-cap wording) — the user asked for "all the issues … fixed" and these are cheap — cost if wrong: a larger fix wave.
25. Final: Ruling: plan defects fixed by the controller in docs: the stock lock order goes into docs/adr/0006-stock-locking.md and the Phase 5 plan; Phase 4 plan's ProductView threshold becomes per size — cost if wrong: none.
26. Final: Ruling: a count on an archived size may raise stock (a stocktake records the shelf); only receiving and returns are refused — ADR 0006 §4 reworded — cost if wrong: stock can be added to an archived size by counting.

### Deferred small findings (60)

1. Task 1: minor (deferred): a SOLD coral with null soldAt counts days to now in JS but NULL in SQL (days filter) — align with COALESCE
2. Task 1: minor (deferred): days filter passes one bound parameter per matching id (id IN (...)); fine at shop scale, hits the 32,767 limit only at huge sizes
3. Task 1: minor (deferred): `found as unknown as Row[]` cast in listCorals
4. Task 1: minor (deferred): phone panel Clear all applies the drafted sort, not the applied one
5. Task 1: minor (deferred): no journey for the chips' Clear all path; days desc covered only by the generic sort test
6. Task 2: minor (deferred): expired WAITING slots count toward the 40-upload cap (could block an iPad user for up to 24 h after dropped uploads) — count READY + unexpired WAITING
7. Task 2: minor (deferred): the upload cap is count-then-create (soft; parallel requests can exceed 40)
8. Task 2: minor (deferred): grey+alpha PNGs flatten to dark grey, not navy (2-band flatten)
9. Task 2: minor (deferred): purge deletes rows before files; a storage error orphans files
10. Task 2: minor (deferred): race tests don't assert the refusal reason (possible vacuous pass)
11. Task 2: minor (deferred): full.jpg is flattened, so a later re-process loses PNG transparency
12. Task 2: minor (deferred): dominantColour/blur of a transparent PNG computed from unflattened RGBA
13. Task 2: minor (deferred): no-op-save coral test sits under describe("photo races")
14. Task 3: minor (deferred): the "draft's own movements can still be removed" test uses a hand-written deleteMany, not discardDraft; no case for a row with both specimenId and inventoryItemId
15. Task 3: minor (deferred): hand-written migration SQL not wrapped in BEGIN/COMMIT
16. Task 4: minor (deferred): every P2002 in transact reads "That SKU is already used." (also product-slug races)
17. Task 4: minor (deferred): SKU-lock check relies on the product row lock; future movement/order writers (stock adjustments, checkout) don't take it — lock InventoryItem/variant before usage() or document
18. Task 4: minor (deferred): HISTORY_NOTE repeated per archived size
19. Task 4: minor (deferred): product.updated audit lists size names only, not old/new price and SKU
20. Task 4: minor (deferred): representative flags stay set when a product stops being livestock
21. Task 4: minor (deferred): opening stock written without an inventory.adjust check (defence in depth)
22. Task 4: minor (deferred): getProduct id not parsed/validated in actions
23. Task 4: minor (deferred): photo reorder/delete logic duplicated between product-photos.ts and the coral service; TX/NO_EDIT/CHANGED/isUniqueClash duplicated across files
24. Task 4: minor (deferred): no test of the SKU lock from an order line; disabled-user test covers create only
25. Task 4: minor (deferred): readSpecs casts non-array elements without validation
26. Task 5: minor (deferred): chooseCategory overwrites a deliberately set livestock flag on saved products
27. Task 5: minor (deferred): price-lock note not linked to disabled inputs via aria-describedby
28. Task 5: minor (deferred): getProduct runs ~4 count queries per size (N+1)
29. Task 5: minor (deferred): `as unknown as` casts for action results (id, notes)
30. Task 5: minor (deferred): journey benign filter ignores all 401/403/404/"Failed to load resource" console errors
31. Task 5: minor (deferred): the last size row with no history has no Remove button
32. Task 6: minor (deferred): photos=missing covers counted products only (unique species without photos excluded)
33. Task 6: minor (deferred): hard-coded colours accent-[#EBC455], bg-[#06090b] instead of tokens
34. Task 6: minor (deferred): ProductForm creates a new subscribe fn each render (hoist no-op)
35. Task 6: minor (deferred): "Select all shown" can exceed the 200-id bulk cap with no message
36. Task 6: minor (deferred): move to an unknown categoryId repeats the skip per product instead of one refusal
37. Task 6: minor (deferred): categoryTree walk re-filters `all` at every node; category sort weakly asserted
38. Task 6: minor (deferred): products list has no productWhere/productOrderBy helpers (inline where + in-memory comparator) — differs from Livestock structure; export reuses listProducts so it can't drift
39. Task 6: minor (deferred): "write DbNull when clearing care" is inline in applyMove while dataOf writes null — two spellings of one rule
40. Task 6: minor (deferred): addSize retry can mask a single dropped click; log when attempt > 1
41. Task 7: minor (deferred): no parser unit tests for src/modules/inventory/query.ts
42. Task 7: minor (deferred): movement export About sheet doesn't say it was cut at 500 rows
43. Task 7: minor (deferred): a test disables the append-only trigger to backdate a movement (insert with createdAt instead)
44. Task 7: minor (deferred): MovementKind duplicates Prisma MovementType; ADJUST_REASONS sits above the module doc comment
45. Task 7: minor (deferred): audit action names mix stock.* (exports) and inventory.* (writes)
46. Task 7: minor (deferred): setThreshold doesn't lock the row (stale "before" in audit under a race)
47. Task 7: minor (deferred): isId copied a third time (move to table-query.ts)
48. Task 5/6 CI fix cb2531d: reviewed — fix correct (keys stay stable, ids follow position); minor (deferred): first unit test only covers within-render uniqueness; diagnostics repeat across later failing checks; module seq still used for keys only.
49. Task 7: minor (deferred): setThreshold has no regression test for the new archived/unique refusals
50. Task 8: minor (deferred): Overview low-stock link goes to state=low,out (Low chip not highlighted)
51. Task 8: minor (deferred): Overview low-stock line silently hidden for roles without inventory.adjust or when the summary fails
52. Task 8: minor (deferred): ProductStock returns null with no message when its lookups fail
53. Task 9: minor (deferred): noise.cjs hard-codes http://localhost:3000 instead of BASE_URL; bare root URL not matched; stray match reported as bare "Load failed"
54. Task 9: minor (deferred): CoralCategoryOption.depth allows 4 and walk recurses to 4 (MAX_DEPTH is 3)
55. Task 9: minor (deferred): a Marine life category row with both counted products and unique pieces shows only "N unique pieces"
56. Task 9: minor (deferred): no test for the "New piece" heading switch; page <title> still "New coral"
57. Task 9: minor (deferred): ?changed=unique alert reappears on reload
58. Final: minor (deferred): stock list sorts Category by path text while products list sorts by tree order
59. Final: minor (deferred): setInventoryModel(QUANTITY) can add a size with the same name as an archived one
60. Final: minor (deferred): the freeze-on-throw (no try/finally) pattern remains in users/, categories/ and auth forms — sweep later

## Phase 4: storefront reads the database

### Decisions (19)

1. Setup: Ruling: no separate worktree; work on claude/magical-mayer-s0l9n4 — cost if wrong: none.
2. Setup: Ruling: subagent-driven (developer asleep; long plan) — cost if wrong: more tokens.
3. Pre-flight: Ruling: unique fish (FSH/INV, Part 2 Task 9) appear on the shop as livestock products' unique pieces? — Phase 4 scope covers coral pages only for unique pieces; a unique fish species with pieces is shown on its marine-life section page as a product card linking to a pieces list ONLY if trivial, otherwise listed as a design question (not built) — cost if wrong: unique fish not visible on the shop until a follow-up.
4. Carry-over: cleanup sweep review (1701177..48b5fe6) — Needs fixes (tests only): (Important) Users "Reset link" journey check can match the stale invite-failure alert — reload or wait for it to clear, then assert with a fresh signal; (Minor) Categories check uses waitForTimeout(200) loop — replace with a web-first wait. Ruling: deferred until Phase 4 Task 1 finishes (both use the test DB; parallel runs give false failures), then resume the cleanup worker — cost if wrong: a weak test for an hour.
5. Task 1: Ruling: the public photo route's 404 sends cache-control no-store (the brief said "no cache header") — stops Cloudflare caching a 404 for a photo published moments later — cost if wrong: none.
6. Task 1: Ruling: reviewer Minor #1 (guard test doesn't cover routes outside src/app/api) and #3 (no r2KeyBase index) included in fix round 1 — cheap and the guard matters for the coming public routes — cost if wrong: none.
7. Task 2: dispatched (BASE 8ed7cf2, implementer a60ae0fdbbcdbfaf6, sonnet). Ruling: /corals/mushrooms → 308 to /corals/soft-corals?type=Mushrooms; unknown ?type= shows the unfiltered list; menus' Mushrooms → Soft corals — per spec; cost if wrong: one redirect target to change.
8. Task 2: Ruling: Minor "Type filter outlives its address" re-graded Important — a shopper following the SubNav from ?type=Mushrooms keeps a stale filter — cost if wrong: none.
9. Task 2: Ruling: Minors empty-notes <p> gap, repeated DB reads (React cache), fish test guard + size/description coverage, DescriptionBlocks duplication included in fix round 1 — all cheap and touch the same files — cost if wrong: a little extra work.
10. Task 3: Ruling: the existing limiter is login-only (LoginFailure rows per attempt); bag/resolve gets a small generic Postgres fixed-window limiter (new RequestLimit table, one atomic upsert, 60/min per IP) in src/modules/auth/rate-limit.ts — the plan's "existing limiter" can't count non-login requests without unbounded rows — cost if wrong: one small table.
11. Task 3: Ruling: on 429 or a network failure the drawer keeps the last resolved lines (or shows lines unpriced with a retry note) and never empties the bag — Singapore mobile networks share IPs (CGNAT) — cost if wrong: none.
12. Task 3: Ruling: Minor "checkout empty-bag flash on direct load" re-graded Important (a shopper sees "Your bag is empty" with a full bag) — cost if wrong: none.
13. Task 3: Ruling: Minor "notes measured against what was sent, not the current bag" folded into the notes fix — same code — cost if wrong: none.
14. Task 4: Ruling: search uses plain ILIKE without pg_trgm indexes — the catalogue is hundreds of rows, a scan is sub-millisecond, and an extension adds an ops step — cost if wrong: one migration adding trigram indexes if the catalogue grows past tens of thousands.
15. Task 4: dispatched (BASE 29a074a, implementer a0fc3662c601634d4, sonnet). Ruling: after Task 4 nothing in src/app/(store) or src/components imports @/data/sample (unit test guards it); admin orders/Overview keep sample orders until Phase 6 — cost if wrong: none.
16. Task 4: Ruling: minors carried into Task 5's dispatch (cheap, same pages): design-issues duplicate 8–10 numbering (move new items to 12–14 and fix references); home crash if no top-level equipment category; search box stale when the address changes outside it (re-graded: a shopper sees "lime" in the box with no results); QuietHero "Shop corals" → first listed coral type; add new arrivals to the look baseline — cost if wrong: a little more Task 5 work.
17. Task 5: dispatched (BASE c8c8bdd, implementer a969a70bafa744376, sonnet), with Task 4 carry-overs. Ruling: JSON-LD escapes < as \u003c; axe issues needing an approved-token change are listed for the owner and only that node excluded — cost if wrong: one exclusion to remove.
18. Final: Ruling: re-graded to Important by effect and put in the fix wave — search NUL byte gives a 500; empty "More SPS" shelf when nothing else is on sale; coral filter sheet focus move + Tab trap; "Notes for this piece" now public but the admin doesn't say so (staff may write supplier/cost notes); breadcrumb to a hidden coral type 404s; "Name ()" when no scientific name; new arrivals empty state; guard check for sitemap.ts visibility imports; cap sold corals in listings to the newest 48; og:image size; keyboard journey asserts Tab trap and focus return; CLAUDE.md CI line + trailing space — each cheap and seen by shoppers or staff — cost if wrong: an hour of work.
19. Final: Ruling (declined-to-judge items): maxPerOrder/collectionOnly → Phase 5; immutable photo cache after unpublish → Phase 7 purge-on-delete; cached 308 loop risk → accepted (dynamic responses no-store); CGNAT bag limiter → as ruled; clientIp right-most XFF → Phase 2 design, Phase 7 sets TRUSTED_IP_HEADER behind Caddy; unique fish off the shop → design item 11; visual differences → owner via design issues; env validated at build → existing pattern; 51st bag line 400 → unrealistic — cost if wrong: small follow-ups.

### Deferred small findings (19)

1. Task 1: minor (deferred): deleting a photo removes its storage folder, which would also remove another item's files if two items shared a seed photo (none do today)
2. Task 1: minor (deferred): visibleSpecimenWhere serves photos of AVAILABLE unique fish/inverts that have no shop page yet (unguessable URLs)
3. Task 1: minor (deferred): no test with a real READY pending upload on disk returning 404 from /media
4. Task 1: minor (deferred): bag-desktop.png baseline retaken in d42efbd (Chromium text-edge drift, 1,888 px) — weakens the approved-look evidence for that one shot; the retake was made before any storefront file changed.
5. Task 2: minor (deferred): the mushrooms integration test checks next.config shape only; the journey covers the real 308.
6. Task 4: minor (deferred): search ID queries return every matching row (drafts, sold, archived) before the visibility filter and cap — fine at today's size; move visibility + LIMIT into the SQL when the catalogue grows.
7. Task 4: minor (deferred): home loads full fish rows just to count them.
8. Task 4: minor (deferred): depthCopy keyed by slug while the Soft corals button keys by code SFT.
9. Task 5: minor (deferred): og:image width/height declare the original size while the URL is the 1600 px copy.
10. Task 5: minor (deferred): product meta description and JSON-LD description slice raw formatting text (**, [](), bullets) mid-word.
11. Task 5: minor (deferred): search page robots {index:false, follow:true} overrides the layout's nofollow before launch.
12. Task 5: minor (deferred): axe exclusion regex could match a parent node containing the placeholder span.
13. Task 5: minor (deferred): keyboard journey doesn't assert Tab stays in the bag drawer or focus returns to Add to bag.
14. Task 5: minor (deferred): the coral filter sheet (open) has no focus move, Tab trap or Escape (pre-existing).
15. Task 5: minor (deferred): SITE_INDEXABLE is build-time for headers/static pages, runtime for robots/sitemap — launch checklist line needed.
16. Task 5: minor (deferred): consumer journeys run once per e2e:setup; CLAUDE.md "CI runs all of the above" now includes the local-only compare; trailing space CLAUDE.md line 9.
17. Task 5: minor (deferred): search-box pushed-queue stale entry when replacing to the same URL (negligible).
18. Final: minor (deferred): after adding a unique coral and pressing Escape, focus falls to body (the opener "In your bag" is disabled); focus-return journey covers a fish size only.
19. Final: minor (deferred): new arrivals empty line reads "browse the corals: ." if no coral type is listed; gallery thumbnail labels still use fixed slot labels.

## Phase 5: checkout, HitPay, holds, worker

### Decisions (28)

1. Setup: Ruling: no separate worktree; work on claude/magical-mayer-s0l9n4 — cost if wrong: none.
2. Setup: Ruling: subagent-driven (developer asleep; highest-risk phase) — cost if wrong: more tokens.
3. Pre-flight: Ruling: execution order T1, T2, T4, T5, T3 — the pages' journeys need the webhook and the worker; T3 (last) also takes T5's Step 3 journey runs and Step 4 extras (HANDOVER, CI with the fake HitPay, docs/design/phase5 screenshots); T5 runs unit/integration/build only — cost if wrong: none (tasks are otherwise independent).
4. Pre-flight: Ruling: "the existing limiter" = limitRequest (Phase 4's generic limiter) — cost if wrong: none.
5. Pre-flight: Ruling: Phase 4 deferred minor "prototype checkout continues with partial lines after a failed resolve" is closed by placeOrder re-pricing on the server (T2/T3 must not submit stale client prices — they never send prices) — cost if wrong: none.
6. Task 1: Ruling: minors carried into Task 2's dispatch (cheap): fake's usage comment + test use /api/hitpay/webhook → /api/webhooks/hitpay; env test back to toEqual with the full object; signature.ts server-only marker; EMAIL_FROM placeholder recorded in docs/planning/placeholders.md; drop the fake's no-op money helper; and the note that createPaymentRequest/getPaymentRequest opts are test-only and must never take client data — cost if wrong: none.
7. Task 2: dispatched (BASE 33fa906, implementer a7fb06c58a697dd06, opus — highest-risk concurrency code). Ruling: placeOrder is a public server action allowlisted in the guard test with a reason; rate limit 10/min per IP; releaseOrder conditional on PENDING_PAYMENT and unpaid so exactly one of paid/released wins — cost if wrong: none.
8. Task 2: Ruling: minors re-graded and fixed in a hardening round — same key + different payload returned the old order (shopper could pay for an old bag) → request hash, refuse "Your bag changed. Please try again."; replay before time checks; no API key fails before reserving; cleanup failure returns the payment message not a raw 500; ADR line on system holds without per-coral AuditLog — cost if wrong: one migration.
9. Task 4: dispatched (BASE 3d4c106, implementer a5d3060cfd99f00c0, opus). Ruling: invalid-signature events stored once per body hash (invalid:<sha256>) to bound junk writes; unknown order/status stored and answered 200; processing errors answer 500 so HitPay retries; late payment applies to EXPIRED and CANCELLED orders — cost if wrong: small.
10. Task 4: Ruling: revised my earlier ruling — invalid-signature rows store only {sha256, bytes, head(256)} and skip storing past 1,000/hour — the route isn't rate-limited and 8 KB attacker JSON per distinct body could fill the disk — cost if wrong: less forensic detail on junk.
11. Task 4: Ruling: minors folded into fix round 1 (cheap, money-related): stale processingError after a successful retry; second charge on the same request flagged "Paid twice"; amount also checked against payments[0]; review reasons appended, never overwritten — cost if wrong: none.
12. Task 4: Ruling: carried into Task 5 (cheap, money-related): lone-surrogate escapes in a signed body make the jsonb insert fail forever (order never paid) → stripNul also replaces lone surrogates, or fall back to {unparsed} on insert failure while processing from verified bytes; payments[0].amount accepted as number or string; the worker prunes signatureValid=false rows older than 30 days — cost if wrong: none.
13. Task 5: dispatched (BASE fae7942, implementer a94a9182767f3e325, sonnet). Ruling: invalid recipient (placeholder shop email) → FAILED at once without retries; real shop email is a launch gate in placeholders.md; WORKER_INTERVAL_SECONDS env (default 30) so journeys can run a fast worker — cost if wrong: none.
14. Task 5: Ruling: minors carried into Task 3 (cheap, same run): wrap the whole runOnce in the worker lock; fresh `now` per step; race test asserts both outcomes occurred (widen delays); log the error name in the webhook storage fallback; dead code in the lease test; docker-compose `exec npm run worker`; email HTML line breaks as escaped lines joined with <br>; Phase 7 launch-gate line: EMAIL_TRANSPORT must be resend in production — cost if wrong: none.
15. Task 3: dispatched (BASE baf89a2, implementer ab25d19ae48d02902, opus) with Task 5 carry-overs. Ruling: bag cleared on paid confirmation, not on placement; return/confirmation show a neutral message without the cookie; lookup never says which field was wrong — cost if wrong: none.
16. Ruling: look-check differences are this container's rendering (same diff on the previous commit), not Task 3 — re-check or re-baseline on the developer's machine; listed for the morning report — cost if wrong: an unnoticed visual change on a shop page.
17. Ruling: Minors 1–6 and 8 re-graded into the fix round by effect (self-collision dropping the shopper's own coral, possible double charge within the hold, copy edits silently changing behaviour, 500 on a bad cookie); old HitPay requests cancelled best-effort, never blocking — cost if wrong: one extra round.
18. Ruling: carry re-review minors 1 (cancel closes a request that just completed), 2 (2xx DELETE with empty body logged as failure) and 4 (Back to checkout shown in "received" mode invites a second payment) into the Phase 5 final fix wave — 4 can cost a shopper a double charge — cost if wrong: small extra fix work.
19. Ruling: one fix wave (fresh opus) takes Important 1, 2, carried 1, 2, 4, the WebKit failure, and new minors 1–4 + launch-gate docs — each touches money or a shopper's trust in "was I charged" — cost if wrong: a longer wave.
20. Ruling: for Important 1, HitPay's own expiry is set a margin before the hold ends so a payment can't start in the last moments, and the return page keeps polling and uses the read-only HitPay check before ever saying "wasn't paid" — cost if wrong: a shopper waits a little longer on "Confirming".
21. Ruling (fix wave R1): HitPay expiry = hold end − min(2 min, hold/4); Payment.expiresAt stores HitPay's expiry — cost if wrong: a shopper can't pay in the hold's last 2 minutes though the panel shows time (design issue 25).
22. Ruling (fix wave R2): "Back to checkout" hidden only in the received state (HitPay said completed), kept on the plain "Confirming…" wait as the way out — cost if wrong: a rare second-payment path.
23. Ruling (fix wave R3): an ended order reads "waiting" when HitPay can't be asked — cost if wrong: with HitPay down a shopper sees "Checking your payment" up to 10 minutes.
24. Ruling (fix wave R4): a cancel closes payment state only when a payment had started; EXPIRED used for both closed states (no CANCELLED payment status) — cost if wrong: Phase 6 filters read EXPIRED payments on CANCELLED orders as "hold expired".
25. Ruling (fix wave R5): no HitPay pre-check before a cancel; a paid-then-cancelled order takes the late-payment path with owner + customer emails — cost if wrong: one avoidable refund.
26. Ruling (fix wave R6): owner review emails reuse order-new-owner with reviewFor/paidCents; dedupe by payload query under the order lock, no index — cost if wrong: an outbox scan on rare flag events.
27. Ruling (fix wave R7): per-order holds in the fake HitPay so the 75 s late-payment journey runs alongside others — cost if wrong: none (test only).
28. Ruling (fix wave R8): new CheckoutCode HOLD_ENDING — cost if wrong: none.

### Deferred small findings (12)

1. Task 2: minor (deferred): OrderSequence row serialises placeOrder until commit (pool of 10, 15 s maxWait); a DB SEQUENCE or taking the number last would lift it if volume grows.
2. Task 2: minor (deferred): if the Payment insert commits but the reply is lost, the order is cancelled while a Payment row exists (webhook can still find it).
3. Task 4: minor (deferred): the race test doesn't assert both arrival orders occurred (invariants are asserted every run).
4. Task 4: minor (deferred): recordPayment marks a payment COMPLETED on amount mismatch, so a later correct payment's id lives only on its event row.
5. Final: minor (deferred): ClearPaidLines repeats its removal on every visit when storage is unavailable (Task 3 review Minor 7).
6. Final: minor (deferred): one cf_order cookie per browser — a second order placed while one is held loses the first order's return/cancel on that device (Task 3 review Minor 9; noted in design issues).
7. Final: minor (deferred): order lookup miss text uses a straight apostrophe where the page had a typographic one (re-review minor 3).
8. Final: minor (deferred): confirmation page reads the order twice per render (generateMetadata + page) (re-review minor 5).
9. Final: minor (deferred): retry closes the old HitPay request before creating the new one; if creation fails the shopper presses Try again once more (re-review minor 6).
10. Final: minor (deferred): one owner email per order and reason — a further charge with the same reason isn't emailed (noted in HANDOVER).
11. Final: minor (deferred): return page 10 s polling sits at the edge of the 6/min per-order HitPay check limit; a tripped limit just reads "waiting".
12. Final: minor (deferred): retryPayment treats only "no Payment row" as still starting; a CREATED row without URL would open a second request (no code creates one).

## Phase 6: orders, customers, reports, settings

### Decisions (36)

1. Ruling: `orders.refund` already exists (Owner only); add only `orders.cancelPaid` and `customers.pdpa`, both Owner only — Deliverable 6 §10 gives the Developer no cancel/refund and no customer export/anonymise ("where §10 allows" allows none) — cost if wrong: one line in BASE.
2. Ruling: Staff toggles already live in Setting['staffPermissions'] read by `session.ts`; T5's Settings writes that key (no new table) — cost if wrong: none.
3. Ruling: Staff "customers: name/phone only" — Staff see customer name/phone; email/addresses need `customers.viewFull` (existing) — matches §10 — cost if wrong: field masking rework.
4. Ruling: `prisma/seed.ts` imports `src/data/sample.ts`; T5 moves the data the seed needs into `prisma/seed-data.ts` (TEST data next to the seed) and deletes `src/data/sample.ts`; the grep check covers `src prisma scripts tests` — the spec says sample data leaves the admin, and the seed must keep working — cost if wrong: one file move.
5. Task 1: implementer DONE_WITH_CONCERNS (478a473; unit 350, integration 442). Rulings 1–8 in task-1-report.md; migration adds EmailStatus CANCELLED.
6. Ruling (T1 implementer, under review): advancing refused while needsReview or fully REFUNDED; today tabs = paid work only; unpaid cancel sets fulfilment CANCELLED; refundable = Payment rows' amounts; resolveReview "refunded" refunds all remaining, optional reference, note required; outbox skips all templates for anonymised customers; notes audit the id not the text; a coral no longer sold to the line is left alone on cancel — cost if wrong: per-item rework, see review.
7. Ruling: Task 2 decides list paging and adds /api/orders/export; Task 3's anonymise also cancels that customer's PENDING outbox rows in its own transaction — carried from T1 concerns — cost if wrong: an unbounded All tab; one email in a narrow race.
8. Ruling: M5 — cancelOrder takes keepOffShelf (variant ids): counted lines already handed over don't go back on the shelf; Task 2's dialog ticks them by default for COLLECTED/DELIVERED — inflated stock would let the shop oversell — cost if wrong: one extra checkbox per line.
9. Ruling: M6 — cancelling a PENDING_PAYMENT order with needsReview or a COMPLETED Payment needs orders.cancelPaid — money was taken — cost if wrong: Staff must ask the Owner.
10. Ruling: confirm T1 ruling 2 (today tabs = paid work only) — unpaid orders scheduled today sit in Awaiting payment — cost if wrong: a tab filter.
11. Ruling: carry M7 (refund prompt says the cap is the requested amount) and M11 (prompt cancel after a full refund) to Task 2; T1 ruling 3 (admin cancel sets fulfilment CANCELLED, shopper cancel doesn't) is a note for Task 4 reports — cost if wrong: none.
12. Ruling (T1 fix round): cancelOrder gains optional fulfilmentStatus (the step the screen showed) so a cancel racing an advance loses with "This order changed…"; keepOffShelf lines write audit only, no movement (onHand unchanged) — cost if wrong: none (optional guard).
13. Task 2: implementer DONE_WITH_CONCERNS (6bc6007; orders journeys 9/9, admin 30/30 Chromium; unit 353, integration 452). Rulings 1–8 in task-2-report.md.
14. Ruling: reverse my dispatch ruling — Staff see the delivery address (recipient, phone, address) on the order page and packing slip, because §10 gives Staff "view orders & advance fulfilment" and a delivery can't be made without it; email and the customer's saved addresses still need customers.viewFull — cost if wrong: Staff see addresses the Owner wanted hidden (one condition).
15. Ruling: accept T2 ruling 1 (work tabs soonest-scheduled first, others newest first) — work queues — cost if wrong: one line.
16. Ruling: M2 — the coral "Not returnable" box is ticked by default when the order was collected/delivered — otherwise a coral the customer has goes back on sale — cost if wrong: the Owner unticks it for a returned coral.
17. Ruling: the test-only flake fix (14d7178) gets no separate task review; the Phase 6 final whole-branch review covers it, and CI (WebKit) is its proof — cost if wrong: a weak assertion slips to the final review.
18. Ruling: no force push; once Task 2's fix round commits, replay its commits onto 14d7178 (`git rebase --onto 14d7178 0f296c1`) so the rename lands with its importers and history stays fast-forward — cost if wrong: one red CI run on 14d7178 stays in history.
19. Ruling: after Task 3 (one journey-running agent at a time), an opus fixer makes this journey deterministic on both engines — preferably real time (no page.clock) since journeys run concurrently, keeping every assertion — cost if wrong: ~65 s more CI time.
20. Task 3: implementer DONE_WITH_CONCERNS (5c98416). Rulings 1–6 + concerns in task-3-report.md (IP in order.placed audit row stays; claimed outbox row can still send; checkout racing anonymise; seed PAID orders lack Payment rows).
21. Ruling: M8 — on the customers screens Staff see name, phone and the order list; total spent needs dashboard.revenue (Staff toggle) — §10 "name/phone only" — cost if wrong: Staff lose a figure the Owner might want them to see (toggle exists).
22. Ruling: M1 — checkout re-reads the customer FOR SHARE after the upsert and avoids an anonymised row — otherwise the new order's emails are cancelled by the worker — cost if wrong: one extra query per checkout.
23. Ruling (T3 fix round): shop-address exclusion compares against store.email (placeholder until Q15); a backoff row is treated like a leased one ("may have been sent"); Staff keep per-order totals on the customer page (shown on Orders anyway), only aggregate Total spent is behind dashboard.revenue — cost if wrong: small.
24. Ruling: carry to Task 5 — the outbox must not drop the Owner's own notifications (new order / needs a look) for an anonymised customer's order; send owner templates to the shop with personal fields stripped — otherwise a refund-needed late payment never reaches the Owner by email — cost if wrong: one rule in outbox.ts.
25. Ruling: PERSONAL_KEYS (exact keys) must be checked against a real HitPay webhook sample before launch — added to the launch gates in Task 5's HANDOVER update — cost if wrong: a personal field HitPay sends survives anonymise.
26. Ruling: the Livestock report covers all unique livestock with a per-section breakdown (from the category tree), relabelled "Unique livestock" — spec says Livestock, Deliverable 6 §8 says specimens; my dispatch's "corals" was too narrow — cost if wrong: relabel/filter back to corals.
27. Ruling (T4 implementer, accepted by review): refunds counted in the period of the order's payment date; reconciliation one row per money payment; valuation includes zero-stock and archived-product sizes; export refusal is 404 — cost if wrong: report definitions.
28. Task 4 fix round 1: 4a4660d (integration 481, unit 361). Ruling (T4 fix): a 'Discounts' row (order totals − items − delivery, shown only when non-zero) keeps section total = gross.
29. Task 5: implementer report in (da11ab8, ae38c67). Rulings 1–10 + 5 concerns in task-5-report.md.
30. Ruling (T5 implementer, accepted): revenue cards net of refunds from the Sales report; "published without photos" matches each list's filter; HitPay "Live" only for api.hit-pay.com; three store facts marked Confirmed (shop name, website, GST line); notification recipients one outbox row per address; build time from .next/BUILD_ID — cost if wrong: small.
31. Ruling: one fix wave (fresh opus, a8d1de5471384e542) takes I1 (per-line choices on the review path + a "Refunded the extra payment" outcome), I2, I3 (needsReview "Cancelled after payment: refund to record"), M1 (section "Not supplied" + Refunds rows), M2 (reconciliation by money payment; store HitPay's taken amount), M3, M4 (close HitPay page on staff cancel; late payment on staff-cancelled order = refund needed), M5, M7 docs, M8 caption, the checkout background inert behind the hold dialog, and one integration run with the test DB in Asia/Singapore — each touches money, stock, or a launch-blocking a11y gap — cost if wrong: a longer wave.
32. Ruling (fix wave): review-path per-line choices required only once the order left the shop; pre-tick COLLECTED/DELIVERED only (as Cancel); "Refunded the extra payment" = refundable − total, sold orders only; Record refund clears only the plain refund-owed flag; staff-cancelled = fulfilment CANCELLED on a CANCELLED order; Sales still by order payment status (odd payments only in reconciliation until resolved); takenCents written on every completion — cost if wrong: see final-fix-report.md.
33. Ruling: accept the fixer's M1 deviation — CANCELLED orders with live fulfilment are not "supplied" (no path sells to them; counting them reintroduces M1) — cost if wrong: a future path would show under "Not supplied" while totals still reconcile.
34. Ruling: Phase 6 screenshots of the review panel and Sales by section are retaken in Phase 7 Task 4 (docs task) — cost if wrong: two stale screenshots until then.
35. Ruling: residual handling (not a second wave) — the same fixer takes Important 1 + the webhook withReason twin, the sign bug, cancelOrder's server-side choice rule (double-sale via a direct action call), and a comment; targeted tests only, around Phase 7 Task 2's runs — load-bearing and one-liners — cost if wrong: a short extra round.
36. Ruling: CI (Chromium + WebKit, committed tree only) stands in for the local orders journeys on the residual fixes — the committed tree doesn't contain Task 2's work in progress — cost if wrong: none if CI is green.

### Deferred small findings (12)

1. Final: minor (deferred): keepOffShelf refusal on an unpaid order says "paid order" (cosmetic).
2. Final: minor (deferred): livestock list still switches to the wide table at md (iPad portrait sideways scroll inside the card) — orders list fixed, livestock not.
3. Final: minor (deferred): admin still has colour literals #8fe0b4 / #f5a090 beside the new attention token.
4. Final: minor (deferred): the checkout page behind the hold dialog isn't made inert while the modal is open (focus is trapped, but the background stays in the accessibility tree).
5. Final: minor (deferred): small duplications in reports (ok/unwrap helpers, sgTime vs placedAtLong).
6. Final: minor (deferred): the reports "Discounts" row would also absorb any future order-level adjustment such as gstCents (unused today).
7. Final: minor (deferred): the audit log shows an order's internal id, not its number (number in details).
8. Final: minor (deferred): PDPA address matching knows only the currently saved notification recipients, not ones removed later.
9. Final: minor (deferred): the orders "waiting=N" filter has no control in the filter panel (chip only).
10. Final: minor (deferred): customer order counts and the Sales average include fully REFUNDED orders (spec says PAID/PARTIALLY_REFUNDED) — caption noted.
11. Final: minor (deferred): a second charge on the same HitPay request under a new payment id is invisible to takenCents/extraCents (pre-existing).
12. Final: minor (deferred): the return page says "received … after the hold ended" for a payment after a staff cancel (Phase 5 wording).

## Phase 7 prep and Phase 8: deploy, R2, CSV import, runbooks

### Decisions (18)

1. Ruling: the spec's "Caddy sends /admin through Cloudflare Access … documented but not enforced" — the Caddyfile gets a commented block and a runbook step; nothing that blocks /admin without Access — cost if wrong: one Caddy block.
2. Ruling: CDN purge on photo delete (launch gate from Phase 4) goes into T1 as a documented hook point in r2-storage (no Cloudflare API call; no account) and a runbook line — cost if wrong: stale photo for the cache TTL.
3. Ruling: TRUSTED_IP_HEADER behind Caddy (launch gate) is set in deploy/.env.production.example with a comment (Caddy sets X-Forwarded-For; with Cloudflare in front, CF-Connecting-IP) — T2 — cost if wrong: rate limits keyed on the proxy IP.
4. Ruling (T1 implementer): fake-S3 test lives in tests/unit (integration setup needs a DB); delete-by-prefix lists then deletes; 2 retries on 5xx/429/network with a 30 s timeout via AwsV4Signer; signed payload hash; account id and bucket validated in env.ts; R2_ENDPOINT accepted in any env (documented test-only); check:security also searches for R2 key values — cost if wrong: see review.
5. Ruling: carry R2 minors 1 (no retry on timeout / overall deadline), 2 (listing page cap), 3 (null only for NoSuchKey), 4 (post-commit deletes best-effort, own storage-failure message), 6 (#config private field) into the Phase 7 final fix wave rather than a separate round — none affects the default local driver or the success path — cost if wrong: R2 failures surface later.
6. Ruling (T2 implementer, under review): worker image = full node_modules and doubles as the tools image; HEALTHCHECK treats 429 as alive; empty env = unset for every variable; optional prod vars commented (test-enforced); one env_file for app/worker/db; Caddy always sets X-Forwarded-For {client_ip}; scan-secrets also scans untracked unignored files; backups on the host via cron + rclone with R2 lifecycle — cost if wrong: see review.
7. Ruling: Cloudflare trusted_proxies on by default and the DO Cloud Firewall (not ufw) as the only source restriction — rate limits must key on the real visitor — cost if wrong: refresh the CF ranges.
8. Ruling: spec item 5's "review pass over auth, RBAC, webhooks, uploads and rate limits" isn't owned by any plan task — after Task 4 a dedicated opus security review covers the whole app (not just this plan's diff), its Critical/Important findings go into the Phase 7 final fix wave, the rest are listed — cost if wrong: one extra review seat.
9. Ruling (T2 fix round): empty EMAIL_TRANSPORT/HITPAY_API_BASE fail in production only when present-but-empty (next build, CI and journeys run production mode without them); cron in root's crontab at 19:15 UTC (Debian cron lacks CRON_TZ) — cost if wrong: an unset value still defaults silently.
10. Ruling (T3 implementer, under review): preview flag `ready` (not `ok`, clashes with Result); empty size → "Standard"; template uses ">" between category names; description/livestock must agree across a product's rows; SKUs compared case-insensitively; one audit row per import — cost if wrong: see review.
11. Ruling: carry "clear the picker on the over-1 MB branch too" (same bug class as Important 1) into the Phase 7 final fix wave — cost if wrong: the owner renames a trimmed file.
12. Task 4 fix round 1: a96298d (unit 471, admin 38/38). Ruling (T4 fix): the visitor-IP check reads the newest Session rows (sign-ins aren't audited with an IP), not the audit log — cost if wrong: none.
13. Ruling: one final fix wave split in two parallel agents by file ownership — code (abafeb2bde6d7e768: C1 script catalogue:base, security M1 hold caps, M2 /64 keys + per-email ceiling + Owner email, cheap Lows, R2 minors 1/2/3/4/6, CSV picker, CI image asserts, log-transport warning) and docs (aefc1c92f9061b202: C1 step, I1–I3, minors, Caddy X-Forwarded-Host, security gates, HANDOVER findings list, T4 nits, design notes) — no shared files, so no conflicts — cost if wrong: a reconcile step.
14. Ruling: Staff two-factor stays the Owner's decision (listed), CSP nonces and PDPA retention deferred to v1.1/owner — cost if wrong: a launch-checklist decision.
15. Ruling (docs fix wave): the review's diff one-liner fixed to [A-Z0-9_]+ (it skipped R2_*); Caddyfile changes validated with `dc run --rm --no-deps caddy caddy validate` and applied with `--force-recreate`; SITE_INDEXABLE build arg on every production build from launch on; the app's own DB role deferred to the developer (v1.1) because prisma.config reads only DATABASE_URL and restore uses --no-privileges; rclone ≥ 1.59.0 — cost if wrong: see final-fix-docs-report.md.
16. Ruling (code fix wave): open-hold caps 2 per visitor key and per email, 10 unique pieces per order, under advisory locks (namespace 50_002, sorted) taken in placeOrder step 0; per-email sign-in ceiling 10 failures/15 min pauses sign-in and emails every Owner (≤1/hour/account); IPv6 keyed by /64; Order.placedIpKey stored (cleared by anonymise); photo processing one at a time; /media query strings handled; CSV template examples use top-level groups — cost if wrong: see final-fix-code-report.md.
17. Ruling: residual round (same code agent) takes N1, N2, N3, N5, N6, N7, N8, the N4 + Owner break-glass docs lines and the import page example — all cheap; N8 and N3 have user-visible or privacy effect — cost if wrong: one short round.
18. Ruling (residual round): placedIpKey omitted from the PDPA export and cleared by a worker step once an order stops waiting for payment; blocked sign-ins write nothing on the request path (lookup, audit, Owner email in the background); Staff without Change prices see the list price on a counted-product in-store sale — cost if wrong: small.

### Deferred small findings (11)

1. Final: minor (deferred): R2_ENDPOINT accepted in production without a start-up warning.
2. Final: minor (deferred): nothing checks that db.env's password matches the one in DATABASE_URL (README is the guard).
3. Final: minor (deferred): IPv6 / Docker userland proxy could hide the visitor IP from Caddy's trusted_proxies match — verify after deploy, or publish A records only.
4. Final: minor (deferred): a quoted "sep=," first line isn't skipped (CSV import).
5. Final: minor (deferred): an imported product's History starts empty (one audit row per import).
6. Final: minor (deferred): thousands-separator parsing accepts leading zeros ("0,001" → S$1.00); Excel doesn't write these and the preview shows the cents.
7. Final: minor (deferred): the photo upload queue is unbounded (one at a time; each waiting upload holds up to 25 MB). **Fixed 3 Dec (e987748): at most 4 wait; more get a 503 and the browser retries.**
8. Final: minor (deferred): RequestLimit rows still pruned probabilistically (1% of requests), not by the worker. **Fixed 3 Dec (1517e19): the worker prunes them a day past their window; the 1% prune is gone.**
9. Final: minor (deferred): optional N4 code change (treat private/loopback/Cloudflare client keys as unknown) not done — the pre-launch visitor-address check covers it.
10. Final: minor (deferred): blocked sign-in background work (lookup + transaction) has no in-flight cap — no worse than before.
11. Final: minor (deferred): audit rows for blocked unknown emails share an entity id per masked address (log detail only).

