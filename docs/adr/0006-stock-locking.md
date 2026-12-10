# 0006: Stock and unique-piece locking order

**Status:** accepted, 1 Dec 2026 (Phase 3 Part 2 final review). It binds Phase 5 (checkout and reservations) and Phase 6 (cancel and refund).

## Context
Three kinds of write touch the same rows:
- staff stock changes: adjust, count, receive;
- staff catalogue edits: change a size's SKU, archive a size, switch a product between counted and unique;
- system writes from Phase 5 on: reserve at checkout, consume when the payment webhook arrives, release when a hold expires, return when an order is refunded.

Without one fixed order, two of these can deadlock, or one can act on a state that changed underneath it. Examples: stock received onto a product that was just switched to unique pieces, or an SKU changed after its first sale.

## Decision
0. **Outlets (2 Dec 2026, outlets design).** An outlet row comes before everything else. A writer that puts a coral or stock *at* an outlet (new coral, Move to outlet, receive, Move stock, a new size's opening stock) takes that outlet `FOR SHARE` and checks it is open (`lockOpenOutlet`); closing an outlet takes it `FOR UPDATE` and only then counts what it holds, taking no other lock, so it can never be part of a cycle. A catalogue edit that makes a new size's row takes the outlet after the product: safe, because a close never waits on a product. The three-way case is safe too: a checkout holds the outlet `FOR SHARE` and waits for a product; a close waits for the outlet `FOR UPDATE`; a catalogue edit holds that product `FOR UPDATE` and asks for the outlet `FOR SHARE`. PostgreSQL grants a share lock that is compatible with the locks already held without queuing it behind a waiting `FOR UPDATE`, so the edit gets the outlet, finishes, and releases the product; no cycle forms. Should PostgreSQL ever find one anyway, it aborts one transaction (40P01) and the caller retries.
   **Memberships (8 Dec 2026, memberships design).** A checkout with a member code takes that `Membership` row `FOR SHARE` next, after the collection outlet and before any product (`memberForCheckout`), and decides the discount from the row as locked. Every admin membership change (edit, Change code, Renew, End now, Covers, Remove details) takes that one row `FOR UPDATE` and no other lock, so it waits for the order or commits first and is seen; it can never be part of a cycle. The checkout's Apply is a preview that reads without locks.
1. **Counted stock.** Stock is kept per outlet: one `InventoryItem` per (size, outlet), unique on the pair. Every writer takes the locks in this order, inside one transaction:
   1. a **share lock on the product row**, taken through the stock row so the lookup and the lock are one step: `SELECT p.id FROM "InventoryItem" i JOIN "ProductVariant" v … JOIN "Product" p … WHERE i.id = $1 FOR SHARE OF p`;
   2. rows that don't exist yet (a size's first delivery or move to an outlet) are made first, `INSERT … ON CONFLICT DO NOTHING`, in (size, outlet) order, before any row is locked for a change (`ensureRows`);
   3. the **stock rows** (`InventoryItem`), always in ascending id order when there are several. A checkout locks every row of its sizes at an open outlet in one `SELECT … ORDER BY id FOR UPDATE`, then each line takes its units from those rows (the collection outlet first, then the one with the most; a line may span outlets, with one `StockReservation` per row). A stock move locks both rows in ascending id. The change itself is one conditional `UPDATE … WHERE "onHand" + Δ >= reserved` (or, for a reservation, `"onHand" - reserved >= q`) `… RETURNING`;
   4. the movement and audit inserts.

   Product and size state (archived, unique) is read **after** the locks, never before.
2. **Catalogue edits** that change what a stock row means take the product row `FOR UPDATE`. Before changing a size's SKU, the edit also locks that size's stock row `FOR UPDATE`, then checks it has no movements or order lines. Every stock writer updates that row, so a first sale can't slip in between.
   **Deletes (10 Dec 2026, owner controls).** A product or size delete takes the product `FOR UPDATE`, then its stock rows `FOR UPDATE` in ascending id, and only then counts order lines and holds; a coral delete takes its species `FOR SHARE` then the coral `FOR UPDATE`; a category delete takes the category `FOR UPDATE`, and a new sub-category takes its parent `FOR SHARE`. Stock history rows go only inside a delete, which sets `cf.catalogue_delete` for its own transaction.
3. **Unique pieces** (corals, unique fish and inverts) are guarded the same way:
   - the species row is taken `FOR SHARE`;
   - the coded category is taken `FOR SHARE` while an ID is created; the code change itself takes it `FOR UPDATE`;
   - status changes are single conditional updates on the piece (`WHERE status = <expected>`).
4. **Staff-only refusals** apply to staff actions only:
   - no receiving or returns onto archived sizes. A count still records what is on the shelf, even above the system figure, because a stocktake must be able to correct the record;
   - no stock on unique products;
   - prices after first publish.

   System writers (online sale, expiry release, refund return) take the same locks, but must succeed on archived sizes and archived products, so a customer's held or paid items are never stranded.
5. **Movement history is append-only** in the database (trigger `InventoryMovement_append_only`). Corrections are new movements, never edits.

## Consequences
- Since review fix round 1: adding stock (receive, a received or return adjustment), putting a coral back on sale (undo loss or sale, a paid cancel's return) and a checkout's coral hold all require the piece's or row's outlet to be open, read under that outlet's share lock or in the conditional UPDATE itself.
- Since outlets (2 Dec 2026): the payment webhook sells each size from its `ACTIVE` reservations (the rows they were held at), or, for a late payment, from the rows `planStock` picks under the same locks; a cancel returns each unit to the row its `CONSUMED` reservation names, so every outlet gets back what it gave.
- Phase 5's `placeOrder` and paid-webhook processing take product share locks, then stock rows sorted by id, then unique pieces by id. The Phase 5 plan's Global Constraints carry this.
- Deadlocks between staff and system writers can't form a cycle. PostgreSQL detects and aborts the rare remaining shapes, and the caller retries.
- The code comment at the top of `src/modules/inventory/service.ts` points here.
- Since the launch fixes, placeOrder's step 0 also takes advisory locks on the visitor's key and the email (namespace 50_002, in sorted order) after the idempotency lock and before any row lock, and counts the open holds under them (at most two per visitor and per email). Only placeOrder takes them, so they can't form a cycle.
- System coral holds and releases (checkout, expiry) write an `InventoryMovement` (STATUS_CHANGE, with the order id) and an `OrderStatusHistory` row, but no per-coral `AuditLog` row: the order itself carries the audit row (`order.placed`). Staff coral changes keep their own audit rows.
