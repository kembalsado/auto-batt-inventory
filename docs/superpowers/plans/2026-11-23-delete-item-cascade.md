# Delete Item Cascade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deleting an item now always succeeds and cascades to erase its batches/stock_movements/movement_allocations, with a stronger confirm dialog and an informative audit summary when there was history.

**Architecture:** A schema migration adds `ON DELETE CASCADE` to every FK edge between `items` and its stock history; `lib/items.ts` gains a `countItemHistory` helper used both to enrich the audit summary (in `deleteItem`, counted just before the delete) and to preview the counts on the Edit Item page (fed into a stronger confirm dialog); the route's now-unreachable FK-violation branch is removed.

**Tech Stack:** Supabase (Postgres), Next.js App Router, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-23-delete-item-cascade-design.md`

## Global Constraints

- Exactly these five FK constraints get `ON DELETE CASCADE` (confirmed via `pg_constraint`, no others reference `items` directly or transitively): `batches_item_id_fkey`, `stock_movements_item_id_fkey`, `stock_movements_batch_id_fkey`, `movement_allocations_movement_id_fkey`, `movement_allocations_batch_id_fkey`.
- `stock_movements_reverses_movement_id_fkey` is untouched — out of scope.
- Confirm dialog: zero history keeps `Delete {sku} — {name}? This can't be undone.` exactly as today; nonzero history switches to a stronger message naming both counts with correct singular/plural.
- Audit summary: `Deleted item {sku}` gains `(N batch(es), M movement(s))` only when N or M is nonzero.
- Next migration file is `0021_items_delete_cascade.sql`.

## Review Focus

- **A cascade must actually remove every dependent row, including the one-level-removed `movement_allocations`, not just the directly-referenced `batches`/`stock_movements`.** A FIFO sale (OUT movement with allocations against an IN batch) is the realistic case that exercises the full chain. (Covered by Task 1's raw schema-level test.)
- **`deleteItem`'s audit summary must count history *before* the delete runs, not after** — the rows are gone afterward, so counting post-delete would silently always report zero. (Covered by Task 2's test asserting the summary names nonzero counts.)
- **The stronger confirm message must get singular/plural right independently for batches and movements** (e.g. "1 batch and 3 movements", not "1 batches and 3 movements"). (Covered by Task 4's test.)
- **An item with history must now return 200, not the old 400** — a leftover branch or stale test could mask a regression back to blocking. (Covered by Task 3's rewritten test, which asserts both the 200 and that the history is actually gone afterward.)
- **The Edit page's history preview and the audit summary's count must agree** — both call the same `countItemHistory`, so a bug in one shows up as a visible mismatch between what the dialog warned about and what the audit log recorded; using one shared helper is what prevents this class of bug rather than two independent counting implementations drifting apart. (Covered structurally — Task 2 defines the one helper, Tasks 2 and 4 both consume it; no separate test needed beyond each task's own.)

---

## Task 1: Migration — cascade the FK chain

**Files:**
- Create: `supabase/migrations/0021_items_delete_cascade.sql`
- Test: `tests/db/items-delete-cascade.test.ts` (new file)

**Interfaces:**
- Consumes: `createCategory` (`@/lib/categories`), `createItem` (`@/lib/items`), `recordStockIn`/`recordStockOut` (`@/lib/movements`), `createAdminClient` (`@/lib/supabase/admin`) — all existing.
- Produces: the cascading schema itself — Tasks 2-4 depend on this migration being applied to the local dev database before their own tests can pass.

- [ ] **Step 1: Write the failing test**

Create `tests/db/items-delete-cascade.test.ts`, following `tests/db/record-stock-in.test.ts`'s exact fixture convention (`randomUUID().slice(0, 8)` runId, a real assistant profile, a category, cleanup in `afterAll`):

```ts
import { createAdminClient } from "@/lib/supabase/admin";
import { createCategory } from "@/lib/categories";
import { createItem } from "@/lib/items";
import { recordStockIn, recordStockOut } from "@/lib/movements";
import { randomUUID } from "node:crypto";

let ASSISTANT_ID: string;
const createdCategoryIds: string[] = [];
const runId = randomUUID().slice(0, 8);

beforeAll(async () => {
  const admin = createAdminClient();
  const { data: assistant } = await admin.auth.admin.createUser({
    email: `test-cascade-${runId}@example.com`,
    password: "test-password-123",
    email_confirm: true,
    user_metadata: { role: "assistant" },
  });
  ASSISTANT_ID = assistant!.user!.id;

  const category = await createCategory(admin, ASSISTANT_ID, `Cascade-${runId}`);
  createdCategoryIds.push(category.id);
});

afterAll(async () => {
  const admin = createAdminClient();
  await admin.from("categories").delete().in("id", createdCategoryIds);
  await admin.from("audit_log").delete().eq("actor_id", ASSISTANT_ID);
  await admin.from("profiles").delete().eq("id", ASSISTANT_ID);
  await admin.auth.admin.deleteUser(ASSISTANT_ID);
});

test("deleting an item cascades to its batches, stock_movements, and movement_allocations", async () => {
  const admin = createAdminClient();
  const category = await createCategory(admin, ASSISTANT_ID, `Cascade-Item-${runId}`);
  createdCategoryIds.push(category.id);
  const item = await createItem(admin, ASSISTANT_ID, {
    sku: `AB-CASCADE-${runId}`,
    name: "Cascades on delete",
    categoryId: category.id,
    unit: "pcs",
  });

  const { batchId } = await recordStockIn(admin, ASSISTANT_ID, {
    itemId: item.id,
    qty: 10,
    unitCost: 5,
    batchDate: "2026-01-01",
  });
  await recordStockOut(admin, ASSISTANT_ID, {
    itemId: item.id,
    qty: 4,
    movementDate: "2026-01-02",
  });

  const countFor = (table: string, column: string, value: string) =>
    admin.from(table).select("*", { count: "exact", head: true }).eq(column, value)
      .then((res) => res.count ?? 0);

  expect(await countFor("batches", "item_id", item.id)).toBe(1);
  expect(await countFor("stock_movements", "item_id", item.id)).toBe(2);
  expect(await countFor("movement_allocations", "batch_id", batchId)).toBe(1);

  const { error } = await admin.from("items").delete().eq("id", item.id);
  expect(error).toBeNull();

  expect(await countFor("batches", "item_id", item.id)).toBe(0);
  expect(await countFor("stock_movements", "item_id", item.id)).toBe(0);
  expect(await countFor("movement_allocations", "batch_id", batchId)).toBe(0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/db/items-delete-cascade.test.ts`
Expected: FAIL — the raw `admin.from("items").delete()...` call returns a foreign-key-violation error (`error` is not null), since the cascade doesn't exist yet.

- [ ] **Step 3: Write the migration in `supabase/migrations/0021_items_delete_cascade.sql`**

```sql
alter table batches
  drop constraint batches_item_id_fkey,
  add constraint batches_item_id_fkey
    foreign key (item_id) references items (id) on delete cascade;

alter table stock_movements
  drop constraint stock_movements_item_id_fkey,
  add constraint stock_movements_item_id_fkey
    foreign key (item_id) references items (id) on delete cascade,
  drop constraint stock_movements_batch_id_fkey,
  add constraint stock_movements_batch_id_fkey
    foreign key (batch_id) references batches (id) on delete cascade;

alter table movement_allocations
  drop constraint movement_allocations_movement_id_fkey,
  add constraint movement_allocations_movement_id_fkey
    foreign key (movement_id) references stock_movements (id) on delete cascade,
  drop constraint movement_allocations_batch_id_fkey,
  add constraint movement_allocations_batch_id_fkey
    foreign key (batch_id) references batches (id) on delete cascade;
```

Apply it to the local dev database: `npx supabase migration up`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/db/items-delete-cascade.test.ts`
Expected: PASS (1 test)

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0021_items_delete_cascade.sql tests/db/items-delete-cascade.test.ts
git commit -m "feat: cascade item deletion to batches, stock_movements, and movement_allocations"
```

---

## Task 2: `countItemHistory` + `deleteItem`'s audit summary

**Files:**
- Modify: `lib/items.ts`
- Test: `tests/lib/items.test.ts`

**Interfaces:**
- Consumes: migration from Task 1 (the cascade must exist for `deleteItem` to succeed on an item with history).
- Produces: `countItemHistory(supabase: SupabaseClient, itemId: string): Promise<{ batchCount: number; movementCount: number }>` — Task 4's Edit page calls this directly.

- [ ] **Step 1: Write the failing tests**

In `tests/lib/items.test.ts`: add `recordStockOut` to the existing `import { recordStockIn } from "@/lib/movements";` line, and add `countItemHistory` to the existing `from "@/lib/items"` import. Replace the existing `"deleteItem rejects deleting an item that already has stock history"` test (this behavior is being intentionally reversed) with:

```ts
test("countItemHistory counts zero for a fresh item", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, {
    sku: `AB-COUNT-ZERO-${runId}`,
    name: "No history",
    categoryId,
    unit: "pcs",
  });
  createdItemIds.push(item.id);

  expect(await countItemHistory(supabase, item.id)).toEqual({ batchCount: 0, movementCount: 0 });
});

test("deleteItem on an item with stock history now succeeds, cascades, and notes the counts in the audit summary", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, {
    sku: `AB-DEL-CASCADE-${runId}`,
    name: "Cascades on delete",
    categoryId,
    unit: "pcs",
  });

  await recordStockIn(supabase, ASSISTANT_ID, {
    itemId: item.id,
    qty: 10,
    unitCost: 5,
    batchDate: "2026-01-01",
  });
  await recordStockOut(supabase, ASSISTANT_ID, {
    itemId: item.id,
    qty: 4,
    movementDate: "2026-01-02",
  });

  expect(await countItemHistory(supabase, item.id)).toEqual({ batchCount: 1, movementCount: 2 });

  await deleteItem(supabase, ASSISTANT_ID, item.id);

  const { data } = await supabase.from("items").select("id").eq("id", item.id).maybeSingle();
  expect(data).toBeNull();

  const { data: log } = await supabase
    .from("audit_log")
    .select("*")
    .eq("entity_id", item.id)
    .eq("action", "item.deleted")
    .single();
  expect(log?.summary).toContain(`AB-DEL-CASCADE-${runId}`);
  expect(log?.summary).toContain("1 batch");
  expect(log?.summary).toContain("2 movements");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/lib/items.test.ts -t "countItemHistory|cascades"`
Expected: FAIL — `countItemHistory is not a function`, and the second test's `deleteItem` call rejects (FK violation, since Task 1's migration is already applied by this point the FK error shouldn't occur — if Task 1 is done first this instead fails on `countItemHistory` not existing).

- [ ] **Step 3: Implement `countItemHistory` and update `deleteItem` in `lib/items.ts`**

Add `countItemHistory(supabase: SupabaseClient, itemId: string): Promise<{ batchCount: number; movementCount: number }>`, placed before `deleteItem`: two `{ count: "exact", head: true }` queries (`.from("batches")` and `.from("stock_movements")`, both `.eq("item_id", itemId)`) run in parallel via `Promise.all`, returning `{ batchCount: batchesResult.count ?? 0, movementCount: movementsResult.count ?? 0 }`.

Update `deleteItem`'s docstring (the current claim that the FK rejects deletion with history is now false) and its body: call `countItemHistory(supabase, itemId)` *before* the `.delete()` call (the rows are gone after), then build the summary as `Deleted item ${data.sku}` plus, only when `batchCount || movementCount` is truthy, a parenthetical ` (${batchCount} batch${batchCount === 1 ? "" : "es"}, ${movementCount} movement${movementCount === 1 ? "" : "s"})`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/lib/items.test.ts`
Expected: PASS (all tests in the file, including the unchanged "removes an item with no history" one)

- [ ] **Step 5: Commit**

```bash
git add lib/items.ts tests/lib/items.test.ts
git commit -m "feat: add countItemHistory and note history counts in deleteItem's audit summary"
```

---

## Task 3: Remove the dead FK-violation branch from the route

**Files:**
- Modify: `app/api/items/[id]/route.ts`
- Test: `tests/api/items.test.ts`

**Interfaces:**
- Consumes: `deleteItem` (Task 2 — now succeeds unconditionally on the FK front).
- Produces: nothing a later task relies on.

- [ ] **Step 1: Rewrite the failing test**

In `tests/api/items.test.ts`, replace `"deleting an item with stock history gets a friendly 400, and the item survives"` with:

```ts
test("deleting an item with stock history succeeds and removes the history too", async () => {
  const admin = createAdminClient();
  const { data: assistant } = await admin.auth.admin.createUser({
    email: "test-items-route-5@example.com",
    password: "test-password-123",
    email_confirm: true,
  });
  createdUserIds.push(assistant!.user!.id);
  const item = await createItem(admin, assistant!.user!.id, {
    sku: "AB-ROUTE-DEL-CASCADE",
    name: "Route Cascade Delete",
    categoryId: null,
    unit: "pcs",
  });
  await recordStockIn(admin, assistant!.user!.id, {
    itemId: item.id,
    qty: 3,
    unitCost: 5,
    batchDate: "2026-01-01",
  });

  const cookie = await signInCookieHeader("test-items-route-5@example.com", "test-password-123");

  const res = await fetch(`${BASE_URL}/api/items/${item.id}`, {
    method: "DELETE",
    headers: { Cookie: cookie },
  });

  expect(res.status).toBe(200);
  const { data } = await admin.from("items").select("id").eq("id", item.id).maybeSingle();
  expect(data).toBeNull();
  const { count: batchesLeft } = await admin
    .from("batches")
    .select("*", { count: "exact", head: true })
    .eq("item_id", item.id);
  expect(batchesLeft).toBe(0);
});
```

(This item is deliberately not pushed to `createdItemIds` — it's already gone after the assertion, same convention the no-history test above it already uses.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/api/items.test.ts -t "succeeds and removes"`
Expected: FAIL — `expect(res.status).toBe(200)` receives `400` (the still-present `isForeignKeyViolation` branch).

- [ ] **Step 3: Remove the dead branch in `app/api/items/[id]/route.ts`**

Remove the `if (isForeignKeyViolation(error)) { ... }` block entirely, and drop `isForeignKeyViolation` from the `import { isForeignKeyViolation, isNotFoundError, describeError } from "@/lib/errors";` line (keep `isNotFoundError` and `describeError`). Update the function's docstring — the "An item that already has stock history ... can't be deleted" sentence is no longer true.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/api/items.test.ts`
Expected: PASS (all tests in the file)

- [ ] **Step 5: Commit**

```bash
git add "app/api/items/[id]/route.ts" tests/api/items.test.ts
git commit -m "fix: remove the now-unreachable stock-history block in DELETE /api/items/[id]"
```

---

## Task 4: Stronger confirm dialog on the Edit Item page

**Files:**
- Modify: `app/(dashboard)/items/[id]/edit/delete-item-button.tsx`
- Modify: `app/(dashboard)/items/[id]/edit/page.tsx`
- Test: `tests/components/delete-item-button.test.tsx`

**Interfaces:**
- Consumes: `countItemHistory` (Task 2, called from `page.tsx`).
- Produces: nothing a later task relies on.

- [ ] **Step 1: Update the existing tests for the new required props**

In `tests/components/delete-item-button.test.tsx`, add `batchCount={0} movementCount={0}` to every existing `<DeleteItemButton itemId="item-1" sku="AB-001" name="12V Battery" />` render call (all 5 existing tests) — these exercise the fetch/confirm/error machinery, not the message content, so they keep asserting today's exact no-history message with counts explicitly zero. Add one new test:

```ts
test("warns about permanently erasing stock history when the item has any", () => {
  vi.spyOn(window, "confirm").mockReturnValue(false);
  vi.stubGlobal("fetch", vi.fn());

  render(
    <DeleteItemButton itemId="item-1" sku="AB-001" name="12V Battery" batchCount={2} movementCount={5} />
  );
  fireEvent.click(screen.getByRole("button", { name: /delete item/i }));

  expect(window.confirm).toHaveBeenCalledWith(
    "Delete AB-001 — 12V Battery? This permanently erases 2 batches and 5 movements of stock history — it cannot be undone."
  );
});

test("gets singular/plural right for exactly one batch and one movement", () => {
  vi.spyOn(window, "confirm").mockReturnValue(false);
  vi.stubGlobal("fetch", vi.fn());

  render(
    <DeleteItemButton itemId="item-1" sku="AB-001" name="12V Battery" batchCount={1} movementCount={1} />
  );
  fireEvent.click(screen.getByRole("button", { name: /delete item/i }));

  expect(window.confirm).toHaveBeenCalledWith(
    "Delete AB-001 — 12V Battery? This permanently erases 1 batch and 1 movement of stock history — it cannot be undone."
  );
});
```

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `npx vitest run tests/components/delete-item-button.test.tsx`
Expected: FAIL on the two new tests (component doesn't accept `batchCount`/`movementCount` yet, confirm message doesn't vary) — the 5 existing tests should still pass once `batchCount={0} movementCount={0}` is added to their render calls, since the zero-history message is unchanged.

- [ ] **Step 3: Update `DeleteItemButton` in `delete-item-button.tsx`**

Add `batchCount: number` and `movementCount: number` to the props type. Replace the inline confirm message with a small helper (module scope, above the component): `buildConfirmMessage(sku: string, name: string, batchCount: number, movementCount: number): string` — when both are zero, returns exactly `` `Delete ${sku} — ${name}? This can't be undone.` ``; otherwise returns `` `Delete ${sku} — ${name}? This permanently erases ${batchCount} ${batchCount === 1 ? "batch" : "batches"} and ${movementCount} ${movementCount === 1 ? "movement" : "movements"} of stock history — it cannot be undone.` ``. Call it from `handleDelete` in place of the old template literal.

- [ ] **Step 4: Wire counts into the Edit page in `page.tsx`**

Import `countItemHistory` from `@/lib/items` (already importing `updateItem, listDistinctModelsAndVariants` from there — add to that line). Add `countItemHistory(supabase, item.id)` as a fourth parallel call in the existing `Promise.all([listCategories(...), listCarMakes(...), listDistinctModelsAndVariants(...)])`, destructuring its result as `{ batchCount, movementCount }`. Pass them through: `<DeleteItemButton itemId={item.id} sku={item.sku} name={item.name} batchCount={batchCount} movementCount={movementCount} />`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/components/delete-item-button.test.tsx`
Expected: PASS (7 tests — 5 existing + 2 new)

- [ ] **Step 6: Typecheck**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 7: Manual verification**

Run `npm run dev`, open the Edit page for an item with no history and confirm the dialog still reads exactly as before; then for an item with at least one batch and movement, confirm the dialog names the correct counts and the item (plus its batches/movements) is gone from the Items list and Stock List after confirming. Record the actual result before moving to Step 8.

- [ ] **Step 8: Commit**

```bash
git add "app/(dashboard)/items/[id]/edit/delete-item-button.tsx" "app/(dashboard)/items/[id]/edit/page.tsx" tests/components/delete-item-button.test.tsx
git commit -m "feat: warn about permanent history loss in the Delete Item confirm dialog"
```
