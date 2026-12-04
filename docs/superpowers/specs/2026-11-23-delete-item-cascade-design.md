# Delete Item — cascade instead of block — design

## Intent

Reverse Delete Item's current behavior: instead of blocking deletion of an item that has stock history (batches/movements), deleting it now permanently erases that history along with it.

## Why

Requested directly, after being walked through the consequences of both ways to allow it (orphaned rows vs. cascade) — this is the explicitly chosen trade-off, not a surprise.

## Goals

- Deleting any item — with or without history — succeeds and removes the item row.
- If the item had batches/stock_movements/movement_allocations, those are also gone afterward (real schema-level cascade, not an app-code loop).
- The confirm dialog on the Edit Item page warns more strongly when the item has history, naming the batch/movement counts, vs. today's generic message for every item regardless.
- The audit log entry for the delete notes the batch/movement counts, since audit text is the one thing that survives the cascade and should stay informative about what was erased.

## Non-goals

- No change to Void (movements stay append-only/corrected-not-deleted when the item itself isn't being deleted).
- No confirmation step beyond the existing `window.confirm` (e.g. no "type the SKU to confirm" friction) — the stronger message text is the mitigation, not a new interaction pattern.
- No soft-delete/deactivate alternative — already discussed and explicitly rejected earlier in this work.

## Anti-goals

- Must never leave an orphaned batches/stock_movements/movement_allocations row behind (defeats the entire point — would be worse than today, a silent reconciliation mismatch rather than a clean block).
- Must never let a signed-in user's accidental double-click or a repeat request leave the system in a confusing partial state — cascade happens in one DB transaction per delete, so this is a property of the schema change, not something app code needs to add.

## Constraints

- Exactly two FKs reference `items(id)` directly (`batches.item_id`, `stock_movements.item_id`) — confirmed via a direct query against `pg_constraint`, no other table does.
- `stock_movements.batch_id -> batches(id)` and both `movement_allocations` FKs (`-> stock_movements(id)`, `-> batches(id)`) also need `ON DELETE CASCADE`, even though every movement in play here also shares the deleted item's `item_id` — without its own cascade, Postgres would still reject deleting a `batches` row out from under a `stock_movements` row referencing it via `batch_id`, regardless of what else is scheduled for deletion in the same statement.
- `stock_movements.reverses_movement_id` (self-referential) is left untouched — `void_movement` never actually sets it (confirmed via that migration's own comment), so it's always null in practice; out of scope.
- `audit_log.entity_id` has no FK at all, and every item/movement audit summary already bakes the SKU in as plain text at write time — this is why the audit trail survives the cascade regardless of schema changes here.

## Approaches

One sensible way for the schema: add `ON DELETE CASCADE` to the five FK edges listed above, confirmed by direct `pg_constraint` inspection rather than reasoning about Postgres's cascade-ordering semantics on paper. This is proven with a raw schema-level integration test (delete via a direct `items` delete, not through the app's `deleteItem`), isolating "is the cascade chain actually complete" from "does the app-layer function behave correctly."

## Decided

- Confirm dialog: counts both zero keeps the existing message (`Delete {sku} — {name}? This can't be undone.`); either nonzero switches to a stronger one naming both counts with correct singular/plural, e.g. `Delete {sku} — {name}? This permanently erases 2 batches and 5 movements of stock history — it cannot be undone.`
- Audit summary: `Deleted item {sku}` gains a parenthetical note when there was history, e.g. `Deleted item AB-001 (2 batches, 5 movements)` — the executor's call, approved by the user ("do also your call regarding the audit log summary").
- A new `countItemHistory(supabase, itemId)` helper in `lib/items.ts` backs both the confirm-dialog preview (called from the Edit page) and the audit-summary note (called from `deleteItem` itself, before the delete, since the counts are gone after).
- The route's `isForeignKeyViolation` → "has stock history" 400 branch is now dead code (nothing can trigger a 23503 from this path anymore) and is removed rather than left in place.

## What's left to the builder

- Exact wording of the stronger confirm message beyond "names both counts, permanent, can't be undone" — pin something reasonable.
