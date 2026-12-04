# Item Vehicle Fitment Tags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace an item's single Make/Model/Variant/Year with any number of vehicle fitment tags (Make + Model + optional Variant + Year range), each added one at a time, so one battery/filter SKU can be tagged for every vehicle it fits.

**Architecture:** A new `item_fitments` table (one row per tag, FK to `items` and nullable FK to `car_makes`) replaces the four vehicle columns on `items`. A shared `lib/item-fitments.ts` module owns the CRUD, the "first tag + count" display formatting, and a full-text search string; `lib/stock-list.ts` and `lib/reports.ts` read through it instead of joining the old columns directly. The Add/Edit Item forms gain a small client-side tag-chip editor that serializes its list into one hidden form field for the existing Server Actions to parse.

**Tech Stack:** Next.js App Router, Supabase (Postgres + RLS), TypeScript, Vitest + React Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-26-item-vehicle-fitment-tags-design.md`

## Global Constraints

- Migration numbering starts at **0022** — `0021` is reserved by the pending, not-yet-applied `docs/superpowers/plans/2026-11-23-delete-item-cascade.md` (its migration file doesn't exist yet as of this plan). Run `ls supabase/migrations/` before Task 1's migration and renumber up if `0021`/`0022` have since landed.
- `item_fitments.make_id` is **nullable** — mirrors `items.make_id`'s existing nullability, never require a Make that the old per-item fields never required (spec, "Decided").
- A tag is one atomic unit — Make + Model + optional Variant + Year range (`year_from`..`year_to`, equal for a single year) — never independent per-field multi-selects (spec, Approaches).
- "First tag" for display always means oldest `created_at` (ties broken by `id`) — never a user-chosen "primary" (spec, Non-goals).
- `item_fitments` RLS mirrors `items` (any authenticated user: select/insert/update/delete), **not** `car_makes`/`categories`'s owner-only update/delete (spec, "What's left to the builder").
- `item_fitments.item_id` is `on delete cascade` from `items`; `item_fitments.make_id` has no cascade (default RESTRICT) from `car_makes` — a fitment tag has no meaning without its item, but deleting an in-use car make must still fail exactly as it does today.
- A new table needs its own explicit grants migration (`grant ... to authenticated, service_role`) — Supabase's local stack only auto-grants tables that existed at initial setup (see `0018_car_makes_grants.sql`'s docstring).
- No new audit-log actions for fitment add/remove — they ride along under the existing `item.created`/`item.updated` entries, same as every other field on these forms (spec, "What's left to the builder").

## Review Focus

- An item with **zero** fitment tags must still render `"—"` everywhere (Items list, Stock List, both exports, item detail) and stay searchable/sortable without throwing on an empty list.
- A tag with only a Make set (no Model/Variant/Year) must format as just the make name — no stray leading/trailing spaces or dangling separators, mirroring the exact old join behavior for a partial vehicle.
- Searching the Items list / Stock List for a vehicle that is **not** the first tag added (e.g. the 3rd of 5) must still surface that item — the whole reason `vehicleSearchText` exists separately from the truncated display string.
- Editing an item down to **zero** tags (removing every existing chip and saving) must actually delete every one of that item's `item_fitments` rows, not leave orphans or error on an empty id list.
- Deleting a car make still referenced by a fitment tag must still fail with a foreign-key violation, exactly as deleting a make still referenced by an item does today — the protection has to move with the column, not get silently dropped.

---

## Task 1: Schema — `item_fitments` table, RLS, grants

**Files:**
- Create: `supabase/migrations/0022_item_fitments.sql`
- Modify: `tests/db/schema.test.ts` (add tests; do not touch the existing `"items has make_id, model, variant, year columns..."` test yet — Task 3 retires it once those columns are actually dropped)

**Interfaces:**
- Produces: table `item_fitments(id uuid pk, item_id uuid not null fk items on delete cascade, make_id uuid fk car_makes, model text, variant text, year_from integer, year_to integer, created_at timestamptz not null default now())`, readable/writable by any `authenticated` user.

- [ ] **Step 1: Write the failing schema tests**

Add to `tests/db/schema.test.ts`, following the file's existing `randomUUID().slice(0,8)` + `createAdminClient`/`createAnonClient` conventions:

```ts
test("item_fitments has item_id, make_id (nullable), model, variant, year_from, year_to columns", async () => {
  const supabase = createAdminClient();
  const { data: category } = await supabase
    .from("categories").insert({ name: `fitment-schema-cat-${Date.now()}` }).select().single();
  const { data: item } = await supabase
    .from("items").insert({ sku: `FITMENT-SCHEMA-${Date.now()}`, name: "x", category_id: category!.id })
    .select().single();
  const { data, error } = await supabase
    .from("item_fitments")
    .insert({ item_id: item!.id })
    .select("id, item_id, make_id, model, variant, year_from, year_to")
    .single();
  expect(error).toBeNull();
  expect(data).toMatchObject({ item_id: item!.id, make_id: null, model: null, variant: null, year_from: null, year_to: null });
  await supabase.from("items").delete().eq("id", item!.id);
  await supabase.from("categories").delete().eq("id", category!.id);
});

test("deleting an item cascades to delete its item_fitments rows", async () => {
  const supabase = createAdminClient();
  const { data: category } = await supabase
    .from("categories").insert({ name: `fitment-cascade-cat-${Date.now()}` }).select().single();
  const { data: item } = await supabase
    .from("items").insert({ sku: `FITMENT-CASCADE-${Date.now()}`, name: "x", category_id: category!.id })
    .select().single();
  const { data: fitment } = await supabase
    .from("item_fitments").insert({ item_id: item!.id, model: "Vios" }).select().single();

  await supabase.from("items").delete().eq("id", item!.id);

  const { data: remaining } = await supabase.from("item_fitments").select("id").eq("id", fitment!.id).maybeSingle();
  expect(remaining).toBeNull();
  await supabase.from("categories").delete().eq("id", category!.id);
});

test("RLS: any authenticated user can select, insert, update, and delete item_fitments", async () => {
  const admin = createAdminClient();
  const runId = randomUUID().slice(0, 8);
  const email = `test-item-fitments-rls-${runId}@example.com`;
  const password = "test-password-123";

  const { data: category } = await admin
    .from("categories").insert({ name: `fitment-rls-cat-${runId}` }).select().single();
  const { data: item } = await admin
    .from("items").insert({ sku: `FITMENT-RLS-${runId}`, name: "x", category_id: category!.id })
    .select().single();

  const { data: userData } = await admin.auth.admin.createUser({
    email, password, email_confirm: true, // no role metadata — a plain authenticated user, same as items_select/insert/update/delete_authenticated
  });
  const userId = userData!.user!.id;

  try {
    const anonClient = createAnonClient();
    await anonClient.auth.signInWithPassword({ email, password });

    const { data: inserted, error: insertError } = await anonClient
      .from("item_fitments").insert({ item_id: item!.id, model: "Vios" }).select().single();
    expect(insertError).toBeNull();

    const { data: selected, error: selectError } = await anonClient
      .from("item_fitments").select("*").eq("id", inserted!.id);
    expect(selectError).toBeNull();
    expect(selected).toHaveLength(1);

    const { data: updated, error: updateError } = await anonClient
      .from("item_fitments").update({ model: "Vios Updated" }).eq("id", inserted!.id).select();
    expect(updateError).toBeNull();
    expect(updated?.[0]?.model).toBe("Vios Updated");

    const { data: deleted, error: deleteError } = await anonClient
      .from("item_fitments").delete().eq("id", inserted!.id).select();
    expect(deleteError).toBeNull();
    expect(deleted).toHaveLength(1);
  } finally {
    await admin.from("items").delete().eq("id", item!.id);
    await admin.from("categories").delete().eq("id", category!.id);
    await admin.from("profiles").delete().eq("id", userId);
    await admin.auth.admin.deleteUser(userId);
  }
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/db/schema.test.ts -t "item_fitments"`
Expected: FAIL — relation "item_fitments" does not exist.

- [ ] **Step 3: Write the migration in `supabase/migrations/0022_item_fitments.sql`**

```sql
create table item_fitments (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items (id) on delete cascade,
  make_id uuid references car_makes (id),
  model text,
  variant text,
  year_from integer,
  year_to integer,
  created_at timestamptz not null default now()
);

alter table item_fitments enable row level security;

create policy "item_fitments_select_authenticated" on item_fitments for select to authenticated using (true);
create policy "item_fitments_insert_authenticated" on item_fitments for insert to authenticated with check (true);
create policy "item_fitments_update_authenticated" on item_fitments for update to authenticated using (true) with check (true);
create policy "item_fitments_delete_authenticated" on item_fitments for delete to authenticated using (true);

grant select, insert, update, delete on item_fitments to authenticated;
grant select, insert, update, delete on item_fitments to service_role;
```

- [ ] **Step 4: Apply the migration locally and run tests to verify they pass**

Run: `supabase migration up` (or the project's equivalent local-apply command), then `npx vitest run tests/db/schema.test.ts -t "item_fitments"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0022_item_fitments.sql tests/db/schema.test.ts
git commit -m "feat: add item_fitments table for multi-vehicle item tags"
```

---

## Task 2: `lib/item-fitments.ts` — CRUD, formatting, and search-text helpers

**Files:**
- Create: `lib/item-fitments.ts`
- Test: `tests/lib/item-fitments.test.ts`

**Interfaces:**
- Consumes: `item_fitments` table (Task 1).
- Produces (used by Tasks 3-10):
  - `interface ItemFitment { id: string; itemId: string; makeId: string | null; makeName: string | null; model: string | null; variant: string | null; yearFrom: number | null; yearTo: number | null; createdAt: string }`
  - `interface FitmentInput { id?: string; makeId: string | null; model: string | null; variant: string | null; yearFrom: number | null; yearTo: number | null }`
  - `listFitmentsForItem(supabase, itemId: string): Promise<ItemFitment[]>` — ordered `created_at asc, id asc`.
  - `listFitmentsForItems(supabase, itemIds: string[]): Promise<Map<string, ItemFitment[]>>` — one bulk query; same ordering per item.
  - `replaceFitmentsForItem(supabase, itemId: string, fitments: FitmentInput[]): Promise<ItemFitment[]>`
  - `formatFitment(fitment: { makeName: string | null; model: string | null; variant: string | null; yearFrom: number | null; yearTo: number | null }): string`
  - `summarizeFitments(fitments: ItemFitment[]): { display: string; searchText: string }`
  - `parseFitmentsJson(raw: string): FitmentInput[]`
  - `listDistinctModelsAndVariants(supabase): Promise<{ models: string[]; variants: string[] }>` (moved here from `lib/items.ts`, reading `item_fitments.model`/`.variant` instead of `items.model`/`.variant`)

- [ ] **Step 1: Write failing pure-function tests (no DB)**

```ts
import { formatFitment, summarizeFitments, parseFitmentsJson } from "@/lib/item-fitments";

test("formatFitment joins only the parts that are set, with no stray spaces", () => {
  expect(formatFitment({ makeName: "Toyota", model: null, variant: null, yearFrom: null, yearTo: null })).toBe("Toyota");
  expect(formatFitment({ makeName: null, model: null, variant: null, yearFrom: null, yearTo: null })).toBe("—");
});

test("formatFitment renders a single-year fitment as one year, and a range with an en dash", () => {
  expect(formatFitment({ makeName: "Toyota", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2018 })).toBe("Toyota Vios 2018");
  expect(formatFitment({ makeName: "Toyota", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2022 })).toBe("Toyota Vios 2018–2022");
});

test("summarizeFitments returns an em dash and empty search text for zero fitments", () => {
  expect(summarizeFitments([])).toEqual({ display: "—", searchText: "" });
});

test("summarizeFitments shows the first (oldest) tag plus a count, but puts every tag in searchText", () => {
  const fitments = [
    { id: "a", itemId: "i", makeId: null, makeName: "Toyota", model: "Wigo", variant: null, yearFrom: null, yearTo: null, createdAt: "2026-01-01T00:00:00Z" },
    { id: "b", itemId: "i", makeId: null, makeName: "Nissan", model: "Terra", variant: null, yearFrom: 2018, yearTo: 2021, createdAt: "2026-01-02T00:00:00Z" },
  ];
  const { display, searchText } = summarizeFitments(fitments);
  expect(display).toBe("Toyota Wigo +1");
  expect(searchText).toContain("Nissan Terra 2018–2021");
});

test("summarizeFitments shows the bare tag with no count when there's exactly one", () => {
  const fitments = [{ id: "a", itemId: "i", makeId: null, makeName: "Toyota", model: "Wigo", variant: null, yearFrom: null, yearTo: null, createdAt: "2026-01-01T00:00:00Z" }];
  expect(summarizeFitments(fitments).display).toBe("Toyota Wigo");
});

test("parseFitmentsJson returns [] for empty/invalid input and parses a valid array", () => {
  expect(parseFitmentsJson("")).toEqual([]);
  expect(parseFitmentsJson("not json")).toEqual([]);
  expect(parseFitmentsJson(JSON.stringify([{ makeId: "m1", model: "Vios", variant: null, yearFrom: 2020, yearTo: 2020 }])))
    .toEqual([{ id: undefined, makeId: "m1", model: "Vios", variant: null, yearFrom: 2020, yearTo: 2020 }]);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/lib/item-fitments.test.ts`
Expected: FAIL — module `@/lib/item-fitments` not found.

- [ ] **Step 3: Implement the pure functions**

`formatFitment`: year part is `null` when `yearFrom == null`; else `String(yearFrom)` when `yearFrom === yearTo`, else `` `${yearFrom}–${yearTo}` `` (en dash). Join `[makeName, model, variant, yearPart].filter(Boolean)` with `" "`; fall back to `"—"` only when every part is empty (shouldn't occur via the UI — Task 7's editor requires at least one field — but stay defensive).

`summarizeFitments`: `{ display: "—", searchText: "" }` for an empty array. Otherwise map every fitment through `formatFitment` (already ordered oldest-first by the query); `display` is the first formatted string alone when there's exactly one, else `` `${first} +${count - 1}` ``; `searchText` is every formatted string joined with `" "`.

`parseFitmentsJson`: `JSON.parse` in a `try`/`catch` returning `[]` on failure or a non-array result; map each element coercing `id` to `string | undefined`, `makeId`/`model`/`variant` to `string | null` (trimmed, empty → `null`), `yearFrom`/`yearTo` to `number | null`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/lib/item-fitments.test.ts`
Expected: PASS (pure-function tests)

- [ ] **Step 5: Write failing DB-integration tests**

Following `tests/lib/car-makes.test.ts`'s fixture convention (`randomUUID().slice(0,8)` runId, a real profile via `createAdminClient().auth.admin.createUser`, cleanup in `afterAll`):

```ts
import { createAdminClient } from "@/lib/supabase/admin";
import { createCategory } from "@/lib/categories";
import { createCarMake } from "@/lib/car-makes";
import { createItem } from "@/lib/items"; // CreateItemInput has no fitments field yet until Task 3 — create plain items here, write fitments only via replaceFitmentsForItem
import {
  listFitmentsForItem, listFitmentsForItems, replaceFitmentsForItem, listDistinctModelsAndVariants,
} from "@/lib/item-fitments";
import { randomUUID } from "node:crypto";

let ASSISTANT_ID: string;
let categoryId: string;
const createdItemIds: string[] = [];
const createdMakeIds: string[] = [];
const createdCategoryIds: string[] = [];
const runId = randomUUID().slice(0, 8);

beforeAll(async () => {
  const admin = createAdminClient();
  const { data: assistant } = await admin.auth.admin.createUser({
    email: `test-item-fitments-${runId}@example.com`, password: "test-password-123", email_confirm: true, user_metadata: { role: "assistant" },
  });
  ASSISTANT_ID = assistant!.user!.id;
  const category = await createCategory(admin, ASSISTANT_ID, `Fitments-${runId}`);
  createdCategoryIds.push(category.id);
  categoryId = category.id;
});

afterAll(async () => {
  const admin = createAdminClient();
  await admin.from("items").delete().in("id", createdItemIds); // cascades item_fitments
  await admin.from("car_makes").delete().in("id", createdMakeIds);
  await admin.from("categories").delete().in("id", createdCategoryIds);
  await admin.from("audit_log").delete().eq("actor_id", ASSISTANT_ID);
  await admin.from("profiles").delete().eq("id", ASSISTANT_ID);
  await admin.auth.admin.deleteUser(ASSISTANT_ID);
});

async function newItem(sku: string) {
  const admin = createAdminClient();
  const item = await createItem(admin, ASSISTANT_ID, { sku, name: "x", categoryId, unit: "pcs" });
  createdItemIds.push(item.id);
  return item;
}

test("listFitmentsForItem returns an item's fitments oldest-first, with the make name joined", async () => {
  const admin = createAdminClient();
  const make = await createCarMake(admin, ASSISTANT_ID, `Fitments-Make-${runId}`);
  createdMakeIds.push(make.id);
  const item = await newItem(`FIT-ORDER-${runId}`);
  await admin.from("item_fitments").insert({ item_id: item.id, model: "Wigo", created_at: "2026-01-01T00:00:00Z" });
  await admin.from("item_fitments").insert({ item_id: item.id, make_id: make.id, model: "Terra", created_at: "2026-01-02T00:00:00Z" });

  const fitments = await listFitmentsForItem(admin, item.id);
  expect(fitments.map((f) => f.model)).toEqual(["Wigo", "Terra"]);
  expect(fitments[1].makeName).toBe(make.name);
});

test("listFitmentsForItems bulk-fetches fitments for multiple items in one call, keyed by item id", async () => {
  const admin = createAdminClient();
  const itemA = await newItem(`FIT-BULK-A-${runId}`);
  const itemB = await newItem(`FIT-BULK-B-${runId}`);
  await replaceFitmentsForItem(admin, itemA.id, [{ makeId: null, model: "Wigo", variant: null, yearFrom: null, yearTo: null }]);
  await replaceFitmentsForItem(admin, itemB.id, [{ makeId: null, model: "Terra", variant: null, yearFrom: null, yearTo: null }]);

  const byItem = await listFitmentsForItems(admin, [itemA.id, itemB.id]);
  expect(byItem.get(itemA.id)?.map((f) => f.model)).toEqual(["Wigo"]);
  expect(byItem.get(itemB.id)?.map((f) => f.model)).toEqual(["Terra"]);
});

test("replaceFitmentsForItem inserts every fitment when the item has none yet", async () => {
  const admin = createAdminClient();
  const item = await newItem(`FIT-INSERT-${runId}`);
  const result = await replaceFitmentsForItem(admin, item.id, [
    { makeId: null, model: "Wigo", variant: null, yearFrom: null, yearTo: null },
    { makeId: null, model: "Terra", variant: null, yearFrom: 2018, yearTo: 2021 },
  ]);
  expect(result).toHaveLength(2);
});

test("replaceFitmentsForItem keeps an existing fitment's id and created_at when it's resubmitted with its id", async () => {
  const admin = createAdminClient();
  const item = await newItem(`FIT-KEEP-${runId}`);
  const [existing] = await replaceFitmentsForItem(admin, item.id, [{ makeId: null, model: "Wigo", variant: null, yearFrom: null, yearTo: null }]);

  const result = await replaceFitmentsForItem(admin, item.id, [{ id: existing.id, makeId: null, model: "Wigo", variant: null, yearFrom: null, yearTo: null }]);
  expect(result).toHaveLength(1);
  expect(result[0].id).toBe(existing.id);
  expect(result[0].createdAt).toBe(existing.createdAt);
});

test("replaceFitmentsForItem deletes a fitment whose id is missing from the new list, and inserts any new ones", async () => {
  const admin = createAdminClient();
  const item = await newItem(`FIT-DIFF-${runId}`);
  const [a, b] = await replaceFitmentsForItem(admin, item.id, [
    { makeId: null, model: "A-Model", variant: null, yearFrom: null, yearTo: null },
    { makeId: null, model: "B-Model", variant: null, yearFrom: null, yearTo: null },
  ]);

  const result = await replaceFitmentsForItem(admin, item.id, [
    { id: a.id, makeId: null, model: "A-Model", variant: null, yearFrom: null, yearTo: null },
    { makeId: null, model: "C-Model", variant: null, yearFrom: null, yearTo: null },
  ]);

  expect(result.map((f) => f.model).sort()).toEqual(["A-Model", "C-Model"]);
  expect(result.find((f) => f.model === "A-Model")?.id).toBe(a.id);
  expect(result.some((f) => f.id === b.id)).toBe(false);
});

test("replaceFitmentsForItem with an empty array deletes every existing fitment for that item", async () => {
  const admin = createAdminClient();
  const item = await newItem(`FIT-CLEAR-${runId}`);
  await replaceFitmentsForItem(admin, item.id, [
    { makeId: null, model: "A-Model", variant: null, yearFrom: null, yearTo: null },
    { makeId: null, model: "B-Model", variant: null, yearFrom: null, yearTo: null },
  ]);

  const result = await replaceFitmentsForItem(admin, item.id, []);
  expect(result).toEqual([]);
});

test("listDistinctModelsAndVariants reads from item_fitments, not items", async () => {
  const item = await newItem(`FIT-DISTINCT-${runId}`);
  const admin = createAdminClient();
  await replaceFitmentsForItem(admin, item.id, [
    { makeId: null, model: `Fitments-Vios-${runId}`, variant: `Fitments-E-${runId}`, yearFrom: null, yearTo: null },
  ]);

  const { models, variants } = await listDistinctModelsAndVariants(admin);
  expect(models).toContain(`Fitments-Vios-${runId}`);
  expect(variants).toContain(`Fitments-E-${runId}`);
});
```

- [ ] **Step 6: Run tests to verify they fail, then implement, then verify they pass**

Run: `npx vitest run tests/lib/item-fitments.test.ts`

Implement `listFitmentsForItem`/`listFitmentsForItems` as bulk selects of `"id, item_id, make_id, model, variant, year_from, year_to, created_at, car_makes(name)"`, ordered `created_at asc, id asc`, mapped into `ItemFitment` (snake_case → camelCase, `car_makes?.name ?? null` → `makeName`).

Implement `replaceFitmentsForItem` as: fetch existing via `listFitmentsForItem`; compute `idsToDelete` in JS as existing ids not present in the input's `id`s; `.delete().in("id", idsToDelete)` **only when non-empty** (an empty `.in()` array is a no-op query, but skip the call entirely rather than rely on that); insert every input entry with no `id` (`item_id`, `make_id`, `model`, `variant`, `year_from`, `year_to`); return `listFitmentsForItem` again. Use `.in("id", idsToDelete)` (array form), never string-interpolated SQL — the ids ultimately originate from client form input.

Move `listDistinctModelsAndVariants` here verbatim from `lib/items.ts:251-277`, changing only `.from("items").select("model, variant")` to `.from("item_fitments").select("model, variant")`.

Run: `npx vitest run tests/lib/item-fitments.test.ts`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add lib/item-fitments.ts tests/lib/item-fitments.test.ts
git commit -m "feat: add lib/item-fitments CRUD and display/search formatting"
```

---

## Task 3: Backfill, drop old `items` vehicle columns, rewire `lib/items.ts`

**Files:**
- Create: `supabase/migrations/0023_backfill_and_drop_item_vehicle_columns.sql`
- Modify: `lib/items.ts` (full file review — remove `make_id`/`model`/`variant`/`year` from `Item` and `CreateItemInput`; add `fitments?: FitmentInput[]`; wire `createItem`/`updateItem` through `replaceFitmentsForItem`; remove `listDistinctModelsAndVariants`, now in `lib/item-fitments.ts`)
- Modify: `tests/lib/items.test.ts`, `tests/lib/car-makes.test.ts`, `tests/db/schema.test.ts`

**Interfaces:**
- Consumes: `replaceFitmentsForItem`, `FitmentInput` (Task 2).
- Produces: `CreateItemInput` without `makeId`/`model`/`variant`/`year`, with `fitments?: FitmentInput[]` — every later task that calls `createItem`/`updateItem` uses this shape.

- [ ] **Step 1: Write the failing migration test**

Add to `tests/db/schema.test.ts` (and delete the now-obsolete `"items has make_id, model, variant, year columns, all nullable"` test at `tests/db/schema.test.ts:241-257` in this same step):

```ts
test("items no longer has make_id, model, variant, or year columns", async () => {
  const supabase = createAdminClient();
  const { error } = await supabase.from("items").select("make_id").limit(1);
  expect(error).not.toBeNull(); // column doesn't exist
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/db/schema.test.ts -t "no longer has"`
Expected: FAIL (columns still exist)

- [ ] **Step 3: Manually verify the backfill, against the local dev DB, before writing the drop-column statements**

Before touching the schema, seed one throwaway item with all four vehicle fields set (via the Supabase Studio SQL editor or `psql`, since the app's own `createItem` no longer accepts them after Task 3 — this step runs against the *pre-migration* local DB state): `insert into items (sku, name, category_id, make_id, model, variant, year) values (...)`. Run only the `insert into item_fitments select ...` statement from Step 4 below (not yet the `drop column`s) directly against the local DB, then `select * from item_fitments where item_id = '<that item's id>'` and confirm one row with the expected `make_id`/`model`/`variant`/`year_from = year_to = year`. Delete the throwaway item and its fitment row. This is the one point in the whole plan where "no existing item's vehicle data is silently lost" (an anti-goal) gets checked against real backfill SQL rather than against a schema shape — do not skip it even though it produces no checked-in test.

- [ ] **Step 4: Write the migration in `supabase/migrations/0023_backfill_and_drop_item_vehicle_columns.sql`**

```sql
insert into item_fitments (item_id, make_id, model, variant, year_from, year_to)
select id, make_id, model, variant, year, year
from items
where make_id is not null or model is not null or variant is not null or year is not null;

alter table items
  drop column make_id,
  drop column model,
  drop column variant,
  drop column year;
```

- [ ] **Step 5: Apply and run tests to verify they pass**

Run: `supabase migration up`, then `npx vitest run tests/db/schema.test.ts -t "no longer has"`
Expected: PASS

- [ ] **Step 6: Rewrite `lib/items.ts`**

`Item` loses `make_id`/`model`/`variant`/`year`. `CreateItemInput` loses `makeId`/`model`/`variant`/`year`, gains `fitments?: FitmentInput[]`.

`createItem`: insert the item row (unchanged fields minus the four removed), then `await replaceFitmentsForItem(supabase, data.id, input.fitments ?? [])` before `recordAudit` — same `item.created` audit entry as today (no per-fitment entries, per Global Constraints).

`updateItem`: update the item row (unchanged fields minus the four removed), then `await replaceFitmentsForItem(supabase, itemId, input.fitments ?? [])` before `recordAudit` — same `item.updated` entry.

Delete `listDistinctModelsAndVariants` (now `lib/item-fitments.ts`).

- [ ] **Step 7: Update `tests/lib/items.test.ts`**

Remove `"createItem accepts and stores make_id, model, variant, and year"` (`tests/lib/items.test.ts:130-143`), `"createItem defaults vehicle fields to null when omitted"` (`:145-155`), the `model: "Civic"` assertion inside `"updateItem changes an item's fields..."` (`:157-171`, drop just that assertion, keep the rest), `"listDistinctModelsAndVariants returns sorted..."` (`:183-192`) and its empty-table counterpart (`:194-202`), and the `import { listDistinctModelsAndVariants } from "@/lib/items"` import.

Add in their place:

```ts
test("createItem writes fitments via replaceFitmentsForItem and they're readable afterward", async () => {
  const supabase = createAdminClient();
  const make = await createCarMake(supabase, ASSISTANT_ID, `ItemsFitment-Make-${runId}`);
  createdMakeIds.push(make.id);
  const item = await createItem(supabase, ASSISTANT_ID, {
    sku: `ITEMS-FIT-${runId}`, name: "Vehicle item", categoryId, unit: "pcs",
    fitments: [{ makeId: make.id, model: "Vios", variant: "1.3 E CVT", yearFrom: 2017, yearTo: 2017 }],
  });
  createdItemIds.push(item.id);
  const fitments = await listFitmentsForItem(supabase, item.id);
  expect(fitments).toHaveLength(1);
  expect(fitments[0]).toMatchObject({ makeId: make.id, model: "Vios", variant: "1.3 E CVT", yearFrom: 2017, yearTo: 2017 });
});

test("createItem with no fitments leaves the item with zero tags", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, { sku: `ITEMS-NOFIT-${runId}`, name: "General item", categoryId, unit: "pcs" });
  createdItemIds.push(item.id);
  expect(await listFitmentsForItem(supabase, item.id)).toEqual([]);
});
```

- [ ] **Step 8: Update `tests/lib/car-makes.test.ts`**

In `"deleteCarMake rejects deleting a car make that's still referenced by an item"` (`tests/lib/car-makes.test.ts:131-150`), replace the `createItem(..., { makeId: make.id })` call with `createItem(..., {})` followed by `await replaceFitmentsForItem(supabase, item.id, [{ makeId: make.id, model: null, variant: null, yearFrom: null, yearTo: null }])`, and clean up the fitment (or rely on the item's cascade delete in the `finally` block) alongside the existing item cleanup.

- [ ] **Step 9: Run full affected test files**

Run: `npx vitest run tests/lib/items.test.ts tests/lib/car-makes.test.ts tests/db/schema.test.ts`
Expected: PASS

- [ ] **Step 10: Typecheck**

Run: `npx tsc --noEmit`
Expected: no errors (this step will likely surface every other file still referencing the removed `Item`/`CreateItemInput` fields — note them, they're fixed in Tasks 4-10, not here)

- [ ] **Step 11: Commit**

```bash
git add supabase/migrations/0023_backfill_and_drop_item_vehicle_columns.sql lib/items.ts tests/lib/items.test.ts tests/lib/car-makes.test.ts tests/db/schema.test.ts
git commit -m "feat: backfill items' vehicle fields into item_fitments and drop the old columns"
```

---

## Task 4: `lib/stock-list.ts` — multi-tag vehicle display and search text

**Files:**
- Modify: `lib/stock-list.ts`
- Modify: `tests/lib/stock-list.test.ts`

**Interfaces:**
- Consumes: `listFitmentsForItems`, `summarizeFitments` (Task 2).
- Produces: `StockListRow` gains `vehicleSearchText: string`; `vehicle` keeps its name and type but now holds `summarizeFitments(...).display` instead of a plain column join — every existing reader of `row.vehicle` (Tasks 6, and the PDF/Excel export routes, which read `StockListRow` as-is) needs no shape change beyond this field addition.

- [ ] **Step 1: Update the failing tests in `tests/lib/stock-list.test.ts`**

Replace `"buildStockListRows computes a joined vehicle string when all fields are set"` (`:314-326`), `"...joins only the vehicle fields that are set..."` (`:328-340`), and `"...falls back to an em dash..."` (`:342-351`) with:

```ts
test("buildStockListRows shows the first tag alone when an item has exactly one fitment", async () => {
  const admin = createAdminClient();
  const make = await createCarMake(admin, OWNER_ID, `StockListTest-Make-${runId}`);
  createdMakeIds.push(make.id);
  const item = await createItem(admin, OWNER_ID, { sku: `${skuPrefix}-VEH`, name: "Vehicle item", categoryId, unit: "pcs" });
  createdItemIds.push(item.id);
  await replaceFitmentsForItem(admin, item.id, [{ makeId: make.id, model: "Vios", variant: "1.3 E CVT", yearFrom: 2017, yearTo: 2017 }]);
  const rows = await buildStockListRows(admin, "owner", { includeInactive: true });
  const row = rows.find((r) => r.id === item.id);
  expect(row?.vehicle).toBe(`${make.name} Vios 1.3 E CVT 2017`);
});

test("buildStockListRows shows the first tag plus a count, but search text covers every tag", async () => {
  const admin = createAdminClient();
  const item = await createItem(admin, OWNER_ID, { sku: `${skuPrefix}-MULTI`, name: "Multi vehicle item", categoryId, unit: "pcs" });
  createdItemIds.push(item.id);
  await replaceFitmentsForItem(admin, item.id, [
    { makeId: null, model: "Wigo", variant: null, yearFrom: null, yearTo: null },
    { makeId: null, model: "Terra", variant: null, yearFrom: 2018, yearTo: 2021 },
  ]);
  const rows = await buildStockListRows(admin, "owner", { includeInactive: true });
  const row = rows.find((r) => r.id === item.id);
  expect(row?.vehicle).toBe("Wigo +1");
  expect(row?.vehicleSearchText).toContain("Terra 2018–2021");
});

test("buildStockListRows falls back to an em dash and empty search text when an item has no fitments", async () => {
  const admin = createAdminClient();
  const item = await createItem(admin, OWNER_ID, { sku: `${skuPrefix}-NOVEH`, name: "No vehicle item", categoryId, unit: "pcs" });
  createdItemIds.push(item.id);
  const rows = await buildStockListRows(admin, "owner", { includeInactive: true });
  const row = rows.find((r) => r.id === item.id);
  expect(row?.vehicle).toBe("—");
  expect(row?.vehicleSearchText).toBe("");
});
```

Also delete this file's now-invalid `makeId:`/`model:`/`variant:`/`year:` arguments to `createItem` wherever else they appear in this file (none besides the three replaced tests, per the earlier read).

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/lib/stock-list.test.ts`
Expected: FAIL (`vehicleSearchText` undefined; old `createItem` fields no longer typecheck)

- [ ] **Step 3: Update `lib/stock-list.ts`**

`ItemWithCategoryRow` (`:64-76`) loses `model`/`variant`/`year`/`car_makes`. The items query (`:131-136`) select string drops `model, variant, year, car_makes(name)`, keeping `"id, sku, name, unit, low_stock_threshold, is_active, categories(name)"`.

After `itemIds` is computed (`:152`), add `const fitmentsByItemId = await listFitmentsForItems(supabase, itemIds);` (only when `itemIds.length > 0`, mirroring the existing batches-query guard).

In the row-building `.map` (`:176-202`), replace the `vehicle:` line with:

```ts
const { display, searchText } = summarizeFitments(fitmentsByItemId.get(item.id) ?? []);
```

and set `vehicle: display, vehicleSearchText: searchText,` on `base`.

Add `vehicleSearchText: string;` to the `StockListRow` interface (`:19-45`), next to `vehicle`.

- [ ] **Step 4: Run to verify tests pass**

Run: `npx vitest run tests/lib/stock-list.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/stock-list.ts tests/lib/stock-list.test.ts
git commit -m "feat: stock list reads vehicle fitments, with first-tag-plus-count display"
```

---

## Task 5: `lib/reports.ts` — same first-tag-plus-count display for item activity

**Files:**
- Modify: `lib/reports.ts`
- No test changes required (`tests/lib/reports.test.ts` asserts nothing about `vehicle`, confirmed by inspection; `tests/components/item-activity-list.test.tsx` only mocks `vehicle` as an opaque string prop and needs no change)

**Interfaces:**
- Consumes: `listFitmentsForItems`, `summarizeFitments` (Task 2).
- Produces: `ItemActivity.vehicle` keeps its `string` type; value now comes from `summarizeFitments(...).display`.

- [ ] **Step 1: Update `getItemActivityByDate`**

`ItemActivityItemRow` (`lib/reports.ts:323-332`) loses `model`/`variant`/`year`/`car_makes`; `ItemActivityItemQueryRow` (`:343-345`) becomes unnecessary (it existed only to type the `car_makes` join shape) — delete it and use `ItemActivityItemRow` directly as the query's cast target.

The `items` query select string (`:555`) becomes `"id, sku, name, unit"`.

After `const items = itemRows as unknown as ItemActivityItemRow[];` (`:561`), add `const fitmentsByItemId = await listFitmentsForItems(supabase, itemIds);` (reusing `itemIds` from `:545`).

In the `.map` building `activity` (`:563-573`), replace the `vehicle:` line (`:567-570`) with `vehicle: summarizeFitments(fitmentsByItemId.get(item.id) ?? []).display,`.

- [ ] **Step 2: Update `getItemActivityByDateRange` the same way**

Same `ItemActivityItemRow` reuse. The second query's select string (`lib/reports.ts:706`) becomes `"id, sku, name, unit"`. After `const items = itemRows as unknown as ItemActivityItemRow[];` (`:711`), add `const fitmentsByItemId = await listFitmentsForItems(supabase, allItemIds);` (reusing `allItemIds` from `:700`). In the `dayItems` map (`:738-751`), replace the `vehicle:` lines (`:744-747`) with `vehicle: summarizeFitments(fitmentsByItemId.get(item.id) ?? []).display,`.

- [ ] **Step 3: Run the existing report tests to confirm no regression**

Run: `npx vitest run tests/lib/reports.test.ts`
Expected: PASS (no test asserted on `vehicle`'s exact value, so this step is a regression check, not a new-behavior check)

- [ ] **Step 4: Typecheck**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 5: Commit**

```bash
git add lib/reports.ts
git commit -m "feat: reports show the same first-tag-plus-count vehicle display"
```

---

## Task 6: Items list / Stock List search — match on every tag, not just the displayed one

**Files:**
- Modify: `app/(dashboard)/items/items-table.tsx`
- Modify: `app/(dashboard)/stock-list/stock-list-table.tsx`
- Modify: `tests/components/items-table.test.tsx`
- Modify: `tests/components/stock-list-table.test.tsx`

**Interfaces:**
- Consumes: `StockListRow.vehicleSearchText` (Task 4).

- [ ] **Step 1: Update the failing component tests**

Add `vehicleSearchText: ""` to every existing mock row literal in both files' `rows` arrays (each currently has `vehicle: "—"` and no `vehicleSearchText` at all — matching Task 4's "zero fitments" behavior).

In `tests/components/items-table.test.tsx`, following the existing fake-timer debounce pattern (`"search filtering waits for the debounce delay..."`, same file) and its `getByLabelText(/search items/i)` query:

```ts
test("search matches a vehicle tag that isn't the one displayed", () => {
  vi.useFakeTimers();
  const rowsWithHiddenTag = [
    ...rows,
    { id: "4", sku: "D", name: "Hidden Tag Item", category: "Cat", qtyOnHand: 1, unit: "pcs", isLowStock: false, isActive: true, vehicle: "Toyota Wigo +1", vehicleSearchText: "Toyota Wigo Nissan Terra 2018–2021" },
  ];
  render(<ItemsTable rows={rowsWithHiddenTag} />);
  fireEvent.change(screen.getByLabelText(/search items/i), { target: { value: "Terra" } });
  act(() => vi.advanceTimersByTime(200));
  expect(screen.getByText("Hidden Tag Item")).toBeInTheDocument();
  vi.useRealTimers();
});
```

In `tests/components/stock-list-table.test.tsx`, same shape, using its own `getByLabelText(/search stock list/i)` query and `<StockListTable rows={...} showCost={false} />` (matching this file's existing search test):

```ts
test("search matches a vehicle tag that isn't the one displayed", () => {
  vi.useFakeTimers();
  const rowsWithHiddenTag = [
    ...rows,
    { id: "4", sku: "D", name: "Hidden Tag Item", category: "Cat", qtyOnHand: 1, unit: "pcs", isLowStock: false, isActive: true, vehicle: "Toyota Wigo +1", vehicleSearchText: "Toyota Wigo Nissan Terra 2018–2021" },
  ];
  render(<StockListTable rows={rowsWithHiddenTag} showCost={false} />);
  fireEvent.change(screen.getByLabelText(/search stock list/i), { target: { value: "Terra" } });
  act(() => vi.advanceTimersByTime(200));
  expect(screen.getByText("Hidden Tag Item")).toBeInTheDocument();
  vi.useRealTimers();
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/components/items-table.test.tsx tests/components/stock-list-table.test.tsx`
Expected: FAIL (filtering still only checks `row.vehicle`, which doesn't contain "Terra")

- [ ] **Step 3: Update the filter predicates**

In `items-table.tsx` (filter logic, currently `row.vehicle.toLowerCase().includes(normalized)`) and `stock-list-table.tsx` (same pattern), change that one line to `row.vehicleSearchText.toLowerCase().includes(normalized)`. Leave every other field (`sku`, `name`, `category`) and the `vehicle` sort accessor/display cell untouched.

- [ ] **Step 4: Run to verify tests pass**

Run: `npx vitest run tests/components/items-table.test.tsx tests/components/stock-list-table.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add app/\(dashboard\)/items/items-table.tsx app/\(dashboard\)/stock-list/stock-list-table.tsx tests/components/items-table.test.tsx tests/components/stock-list-table.test.tsx
git commit -m "fix: items/stock list search matches every vehicle tag, not just the displayed one"
```

---

## Task 7: `FitmentTagEditor` — the add/remove tag-chip client component

**Files:**
- Create: `app/(dashboard)/items/fitment-tag-editor.tsx`
- Test: `tests/components/fitment-tag-editor.test.tsx`

**Interfaces:**
- Consumes: `FitmentInput` (Task 2, re-exported type shape — this component's chip, minus the client-only `key`, is exactly a `FitmentInput`).
- Produces (used by Tasks 8-9):
  ```ts
  interface FitmentChip { key: string; id?: string; makeId: string | null; model: string | null; variant: string | null; yearFrom: number | null; yearTo: number | null }
  interface FitmentTagEditorProps {
    makes: { id: string; name: string }[];
    modelSuggestions: string[];
    variantSuggestions: string[];
    initialFitments: FitmentChip[];
    fieldName?: string; // hidden input's `name`, default "fitments"
  }
  export function FitmentTagEditor(props: FitmentTagEditorProps): JSX.Element
  ```
  Renders a hidden `<input type="hidden" name={fieldName}>` whose `value` is `JSON.stringify(chips.map(({ key, ...rest }) => rest))` — exactly the array shape `parseFitmentsJson` (Task 2) parses server-side, modulo `key`.

- [ ] **Step 1: Write the failing component test**

Following `tests/components/delete-item-button.test.tsx`'s RTL conventions:

```ts
import { render, screen, fireEvent } from "@testing-library/react";
import { FitmentTagEditor } from "@/app/(dashboard)/items/fitment-tag-editor";

const makes = [{ id: "m1", name: "Toyota" }];

test("starts with the initial chips rendered and serialized into the hidden field", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} modelSuggestions={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2018 }]} />
  );
  expect(screen.getByText(/Toyota/)).toBeInTheDocument();
  expect(screen.getByText(/Vios/)).toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2018 }]);
});

test("Add appends a new chip (no id) with the entered fields, and updates the hidden field", () => {
  const { container } = render(<FitmentTagEditor makes={makes} modelSuggestions={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Terra" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(screen.getByText(/Terra/)).toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Terra", variant: null, yearFrom: null, yearTo: null }]);
});

test("Add does nothing when every field is empty", () => {
  render(<FitmentTagEditor makes={makes} modelSuggestions={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(screen.queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
});

test("removing a chip drops it from both the display and the hidden field", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} modelSuggestions={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2018 }]} />
  );
  fireEvent.click(screen.getByRole("button", { name: /remove/i }));
  expect(screen.queryByText(/Vios/)).not.toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([]);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/components/fitment-tag-editor.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `FitmentTagEditor`**

`"use client"` component with `const [chips, setChips] = useState<FitmentChip[]>(initialFitments)` and local controlled inputs for the add-row — each with a `<Label htmlFor="fitment-model">Model</Label>` (and so on for Make/Variant/Year-from/Year-to) paired to its input's `id`, same `<Label>`/`<Input>` pairing convention `new/page.tsx` already uses, so `getByLabelText(/model/i)` etc. resolve: Make `<select id="fitment-make">`, Model `<Input id="fitment-model" list=...>`, Variant `<Input id="fitment-variant" list=...>`, Year-from/Year-to `<Input id="fitment-year-from"/"fitment-year-to" type="number">`. "Add" is disabled (or a no-op) unless at least one of makeId/model/variant/yearFrom is non-empty; on click, append `{ key: crypto.randomUUID(), makeId, model, variant, yearFrom, yearTo }` (no `id`) to `chips`, clear the add-row inputs. Each chip renders via `Badge` (secondary/outline variant) showing `formatFitment`-equivalent text (import `formatFitment` from `lib/item-fitments.ts`, feeding it the chip's own fields plus the matching make's `name` looked up from `makes`) with an accessible "Remove" button (`aria-label="Remove <formatted text>"` or a visible "Remove" label satisfying `getByRole("button", { name: /remove/i })`) that filters `chips` by `key`. Render `<input type="hidden" name={fieldName ?? "fitments"} value={JSON.stringify(chips.map(({ key, ...rest }) => rest))} readOnly />`.

- [ ] **Step 4: Run to verify tests pass**

Run: `npx vitest run tests/components/fitment-tag-editor.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add app/\(dashboard\)/items/fitment-tag-editor.tsx tests/components/fitment-tag-editor.test.tsx
git commit -m "feat: add FitmentTagEditor for entering multiple vehicle tags per item"
```

---

## Task 8: Add Item page — wire in the tag editor

**Files:**
- Modify: `app/(dashboard)/items/new/page.tsx`

**Interfaces:**
- Consumes: `FitmentTagEditor`, `FitmentChip` (Task 7); `parseFitmentsJson` (Task 2); `listCarMakes` (existing); `listDistinctModelsAndVariants` (now from `lib/item-fitments.ts`).

- [ ] **Step 1: Remove the single Make/Model/Variant/Year fields and their raw-field round-tripping**

Delete the `makeId`/`model`/`variant`/`year` entries from `RawItemFormFields` (`:20-30`) and from `rawFields` in `addItem` (`:63-73`), and delete their four `<div>` blocks (`:221-284`). Add `fitments: string;` to `RawItemFormFields` instead, and `fitments: formData.get("fitments")` (raw JSON string, default `"[]"`) into `rawFields`.

- [ ] **Step 2: Parse and pass fitments through to `createItem`**

In `addItem`, add `const fitments = parseFitmentsJson(String(formData.get("fitments") ?? "[]"));` and pass `fitments` into the `createItem(...)` call (`:99-109`) alongside the existing fields.

- [ ] **Step 3: Round-trip fitments through the error redirect**

`buildErrorRedirectParams` already spreads every field in `rawFields` into `URLSearchParams`, so adding `fitments` (the raw JSON string) to `RawItemFormFields`/`rawFields` in Step 1 is sufficient — no separate handling needed. Add `fitments?: string` to the page's `searchParams` type (`:132-143`).

- [ ] **Step 4: Render `FitmentTagEditor` in place of the removed fields**

In `NewItemPage`, replace `listDistinctModelsAndVariants(supabase)` import source with `@/lib/item-fitments`. Parse the round-tripped `fitments` search param back into `FitmentChip[]` (via `parseFitmentsJson`, mapping each entry to add a fresh `key: crypto.randomUUID()`) when `error` is set, else `[]` for a fresh form. Render `<FitmentTagEditor makes={makes} modelSuggestions={models} variantSuggestions={variants} initialFitments={fitmentChips} />` where the single Make select used to be.

- [ ] **Step 5: Typecheck**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 6: Commit**

```bash
git add app/\(dashboard\)/items/new/page.tsx
git commit -m "feat: Add Item form uses the fitment tag editor for multiple vehicles"
```

---

## Task 9: Edit Item page — wire in the tag editor, prefilled from existing fitments

**Files:**
- Modify: `app/(dashboard)/items/[id]/edit/page.tsx`

**Interfaces:**
- Consumes: same as Task 8, plus `listFitmentsForItem` (Task 2) to prefill on first load.

- [ ] **Step 1: Remove the single Make/Model/Variant/Year fields, same as Task 8's Step 1**

Same edits to `RawItemFormFields`, `rawFields` in `updateItemAction`, and the four `<div>` blocks (`:264-327`).

- [ ] **Step 2: Parse and pass fitments through to `updateItem`**

Same as Task 8's Step 2, calling `updateItem(supabase, user.id, itemId, { ..., fitments })`.

- [ ] **Step 3: Load existing fitments on first render, round-trip on error, same as Task 8**

On first load (`error` unset), fetch `await listFitmentsForItem(supabase, item.id)` and map to `FitmentChip[]` (`key` = the fitment's own `id`, since it's stable and unique). On an error redirect, parse the round-tripped `fitments` param instead (mirroring `fromError` ? ... : ... for every other field, `:196-207`).

- [ ] **Step 4: Render `FitmentTagEditor`**

Same as Task 8's Step 4, feeding the appropriate `initialFitments` from Step 3.

- [ ] **Step 5: Typecheck**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 6: Commit**

```bash
git add app/\(dashboard\)/items/\[id\]/edit/page.tsx
git commit -m "feat: Edit Item form uses the fitment tag editor, prefilled with existing tags"
```

---

## Task 10: Item detail page — show every fitment tag

**Files:**
- Modify: `app/(dashboard)/items/[id]/page.tsx`

**Interfaces:**
- Consumes: `listFitmentsForItem`, `formatFitment` (Task 2).

- [ ] **Step 1: Replace the single Make/Model/Variant/Year `<dl>` entries**

Remove the `item.car_makes?.name`/`item.model`/`item.variant`/`item.year` blocks (`:138-161`) and the `car_makes(name)` join from the item query (`:94`, now just `"*"` is enough since the vehicle columns are gone). Fetch `const fitments = await listFitmentsForItem(supabase, item.id);` alongside `getItemStockSummary`. Render each fitment (via `formatFitment`, resolving `makeName` from a `listCarMakes` lookup or, simpler, extend `listFitmentsForItem`'s existing `car_makes(name)` join — it's already selected, just confirm `ItemFitment.makeName` is populated) as a `Badge` in place of the removed `<dl>` entries; render nothing (or a line reading "No vehicles tagged") when `fitments.length === 0`.

- [ ] **Step 2: Typecheck**

Run: `npx tsc --noEmit`
Expected: no errors

- [ ] **Step 3: Commit**

```bash
git add app/\(dashboard\)/items/\[id\]/page.tsx
git commit -m "feat: item detail page shows every vehicle fitment tag"
```

---

## Task 11: Manual verification

**Files:** none (no code changes — this task is a browser walkthrough, per this project's standard of testing a UI change live before calling it done)

- [ ] **Step 1: Start the app**

Use the `run` skill (or `npm run dev`) to start the app against the local Supabase instance.

- [ ] **Step 2: Walk the golden path**

Add a new item with zero tags, save, confirm it shows "—" everywhere (Items list, Stock List, item detail). Edit it, add three fitment tags (including one with a year range and one with no Make), save, confirm the Items list and Stock List both show "<first tag> +2" and the item detail page lists all three. Search the Items list and Stock List for text that only matches the *third* tag and confirm the item still appears. Remove all three tags via Edit and save; confirm the item reverts to "—" everywhere. Export the Day and Month Excel reports (`/api/reports/excel`) for a date with activity on this item and confirm the `Vehicle`-equivalent column reads the same "first tag + count" style.

- [ ] **Step 3: Confirm the car-make FK protection still holds**

Tag an item with a specific car make, then try to delete that make from `/makes`; confirm it's still rejected.

- [ ] **Step 4: Run the full test suite and typecheck one more time**

Run: `npx vitest run` and `npx tsc --noEmit`
Expected: PASS / no errors

No commit for this task (verification only).
