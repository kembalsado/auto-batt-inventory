# Fitment "Present" Year-to Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a vehicle fitment's Year-to be marked "Present" (still in current production) by typing "P", stored distinctly from any fixed year so it never goes stale, and displayed as `"<Year-from>–Present"`.

**Architecture:** A new `year_to_present` boolean column on `item_fitments`, threaded through the existing three fitment shapes (`ItemFitment`, `FitmentInput` in `lib/item-fitments.ts`; `FitmentChip` in `fitment-tag-editor.tsx`) as a required field, plus the editor's Year-to input switching from `type="number"` to `type="text"` to accept the letter.

**Tech Stack:** Next.js Server Actions, Supabase/Postgres, React (client component), Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-04-fitment-present-year-design.md`

## Global Constraints

- `year_to` stays a plain integer column; "Present" is a separate boolean, never a sentinel number in `year_to`.
- No database CHECK constraint ties `year_to_present` to `year_from`/`year_to` — the mutual-exclusivity and "Present requires Year-from" rules live only in `parseFitmentsJson` and the editor, matching the existing inverted-year-range rule's precedent.
- `yearToPresent` is **not optional** on `ItemFitment`, `FitmentInput`, and `FitmentChip` — every existing literal of these shapes must be updated, not defaulted silently.
- This plan does not touch the Make+Model duplicate check (`isDuplicate` in `fitment-tag-editor.tsx`) — it stays independent of Year.

## Review Focus

- A fitment marked "Present" with no Year-from must be refused (silent no-op), not silently stored as "Present" alone or crash the format/parse layer.
- `parseFitmentsJson` must still reject a hand-crafted POST that sets `yearToPresent: true` together with a numeric `yearTo` — `yearTo` must come back `null`, not the submitted number.
- A non-boolean `yearToPresent` (e.g. the string `"yes"`, the number `1`, `undefined`) from raw JSON must coerce to `false`, not throw or pass through truthy.
- Marking one fitment "Present" must not affect the Make+Model duplicate check for a different Year on the same Make+Model (the two features must stay independent).
- Every existing fitment (seeded before this change) must still display and round-trip correctly with `year_to_present` defaulting to `false` — nothing retroactively becomes "Present".

---

### Task 1: `year_to_present` column

**Files:**
- Create: `supabase/migrations/0029_item_fitments_year_to_present.sql`
- Modify: `tests/db/schema.test.ts`

**Interfaces:**
- Produces: the `item_fitments.year_to_present` column (`boolean not null default false`), read by Task 2's `FITMENT_SELECT`.

- [ ] **Step 1: Write the failing test**

Modify the existing test in `tests/db/schema.test.ts` (currently lines 247-263):

```ts
test("item_fitments has item_id, make_id (nullable), model, variant, year_from, year_to, year_to_present columns", async () => {
  const supabase = createAdminClient();
  const { data: category } = await supabase
    .from("categories").insert({ name: `fitment-schema-cat-${Date.now()}` }).select().single();
  const { data: item } = await supabase
    .from("items").insert({ sku: `FITMENT-SCHEMA-${Date.now()}`, name: "x", category_id: category!.id })
    .select().single();
  const { data, error } = await supabase
    .from("item_fitments")
    .insert({ item_id: item!.id })
    .select("id, item_id, make_id, model, variant, year_from, year_to, year_to_present")
    .single();
  expect(error).toBeNull();
  expect(data).toMatchObject({ item_id: item!.id, make_id: null, model: null, variant: null, year_from: null, year_to: null, year_to_present: false });
  await supabase.from("items").delete().eq("id", item!.id);
  await supabase.from("categories").delete().eq("id", category!.id);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/db/schema.test.ts -t "year_to_present"`
Expected: FAIL — `error` is not null (`column item_fitments.year_to_present does not exist`), since the column doesn't exist yet. (If no local Supabase instance is reachable, this and every other DB-backed test in the suite fail the same pre-existing way documented in this branch's prior task — note that in the ledger and move on to Step 3 regardless, since the column and the SQL are still correct to write.)

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/0029_item_fitments_year_to_present.sql`:

```sql
-- Auto Batt Inventory — item_fitments.year_to_present
--
-- Marks a fitment's year range as open-ended ("still in current
-- production") instead of a fixed end year. `year_to` stays null when
-- this is true — the two are mutually exclusive, enforced in
-- lib/item-fitments.ts's parseFitmentsJson rather than a CHECK
-- constraint here, matching how the existing inverted-year-range rule is
-- also app-layer only (see that function's doc-comment).
--
-- Defaults every existing row to false: this only adds the capability
-- going forward, nothing is retroactively marked "Present".

alter table item_fitments
  add column year_to_present boolean not null default false;
```

Apply it to the local database with whatever this project's established command is (e.g. `supabase db reset` or `supabase migration up`) if a local Supabase instance is reachable.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/db/schema.test.ts -t "year_to_present"`
Expected: PASS (if a local Supabase instance is reachable; otherwise same pre-existing connectivity failure as every other DB-backed test — ledger it, don't treat it as this task's failure).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0029_item_fitments_year_to_present.sql tests/db/schema.test.ts
git commit -m "feat: add item_fitments.year_to_present column"
```

---

### Task 2: Thread `yearToPresent` through `lib/item-fitments.ts`

**Files:**
- Modify: `lib/item-fitments.ts`
- Modify: `tests/lib/item-fitments.test.ts`, `tests/lib/stock-list.test.ts`, `tests/lib/items.test.ts`, `tests/lib/car-makes.test.ts`, `tests/api/makes.test.ts`

**Interfaces:**
- Consumes: Task 1's `item_fitments.year_to_present` column.
- Produces: `ItemFitment.yearToPresent: boolean`, `FitmentInput.yearToPresent: boolean` — both required, read by Task 3's `fitment-tag-editor.tsx` and its pages.

- [ ] **Step 1: Write the failing tests**

Add to `tests/lib/item-fitments.test.ts`, near the existing `formatFitment`/`parseFitmentsJson` tests:

```ts
test("formatFitment renders \"<Year-from>–Present\" when yearToPresent is true", () => {
  expect(formatFitment({ makeName: "Toyota", model: "Vios", variant: null, yearFrom: 2015, yearTo: null, yearToPresent: true }))
    .toBe("Toyota Vios 2015–Present");
});

test("formatFitment falls back to bare \"Present\" when yearToPresent is true but yearFrom is null", () => {
  // Defensive only — the editor and parseFitmentsJson both refuse this
  // combination, but formatFitment must still render something sane for
  // data that reached it some other way.
  expect(formatFitment({ makeName: "Toyota", model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: true }))
    .toBe("Toyota Vios Present");
});

test("parseFitmentsJson keeps yearToPresent true and forces yearTo to null, even if a numeric yearTo was also submitted", () => {
  expect(parseFitmentsJson(JSON.stringify([{ model: "Vios", yearFrom: 2015, yearTo: 2020, yearToPresent: true }])))
    .toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: 2015, yearTo: null, yearToPresent: true }]);
});

test("parseFitmentsJson coerces a non-boolean yearToPresent to false", () => {
  for (const raw of ["yes", 1, undefined, null]) {
    expect(parseFitmentsJson(JSON.stringify([{ model: "Vios", yearFrom: 2015, yearToPresent: raw }])))
      .toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: 2015, yearTo: null, yearToPresent: false }]);
  }
});

test("parseFitmentsJson resets yearToPresent to false when yearFrom ends up null, same as the inverted-range convention", () => {
  // No yearFrom submitted at all.
  expect(parseFitmentsJson(JSON.stringify([{ model: "Vios", yearToPresent: true }])))
    .toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]);
  // yearFrom submitted but out of bounds, so toNullableYear nulls it.
  expect(parseFitmentsJson(JSON.stringify([{ model: "Vios", yearFrom: 1200, yearToPresent: true }])))
    .toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]);
  // An entry whose only content was an invalid standalone yearToPresent is dropped entirely, same as any other blank entry.
  expect(parseFitmentsJson(JSON.stringify([{ yearToPresent: true }]))).toEqual([]);
});
```

Every pre-existing object literal in `tests/lib/item-fitments.test.ts` that is (or is compared against) an `ItemFitment` or `FitmentInput` — every `formatFitment` and `summarizeFitments` fixture at the top of the file (lines 16-43), every `parseFitmentsJson` expectation, and every `replaceFitmentsForItem` call's `fitments` argument — needs `yearToPresent: false` added, since the field becomes required. Do this now, in the same step, rather than after the implementation step: these literals won't compile/compare correctly once Step 3 lands otherwise. Do the equivalent for the `fitments`/comparison literals in `tests/lib/stock-list.test.ts` (line ~322, ~333-334), `tests/lib/items.test.ts` (line ~127, ~132, ~156), `tests/lib/car-makes.test.ts` (line ~186), and `tests/api/makes.test.ts` (line ~259).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/lib/item-fitments.test.ts`
Expected: the 5 new tests FAIL (the `yearToPresent` field doesn't exist on the real output yet). The literal updates you just made to the pre-existing tests should make those still PASS against the *current* (pre-Step-3) code, since `formatFitment`/`parseFitmentsJson` currently just ignore the extra `yearToPresent` key on their inputs — if any of them fail instead, read the diff before proceeding to Step 3.

- [ ] **Step 3: Implement in `lib/item-fitments.ts`**

Add `yearToPresent: boolean;` to the `ItemFitment` interface (after `yearTo`, line 16) and the `FitmentInput` interface (after `yearTo`, line 33). Add `year_to_present: boolean;` to the `FitmentRow` type (after `year_to`, line 43). In `FITMENT_SELECT` (line 49), insert `year_to_present` into the column list right after `year_to` and before `created_at`: `"id, item_id, make_id, model, variant, year_from, year_to, year_to_present, created_at, car_makes(name)"`.

In `toItemFitment` (line 132), add `yearToPresent: row.year_to_present,` after `yearTo: row.year_to,`.

In `replaceFitmentsForItem`'s insert mapping (line ~271-281), add `year_to_present: f.yearToPresent,` after `year_to: f.yearTo,`.

Change `formatFitment`'s parameter type (line 304-310) to add `yearToPresent: boolean;` after `yearTo: number | null;`, and change its `yearPart` computation (lines 311-316) to:

```ts
const yearPart = fitment.yearToPresent
  ? fitment.yearFrom == null
    ? "Present"
    : `${fitment.yearFrom}–Present`
  : fitment.yearFrom == null
    ? null
    : fitment.yearFrom === fitment.yearTo
      ? String(fitment.yearFrom)
      : `${fitment.yearFrom}–${fitment.yearTo}`;
```

In `parseFitmentsJson` (line ~419-436), after computing `yearFrom`/`yearTo` and the existing inverted-range check, add the "Present" handling in this order (order matters — forcing `yearTo` null first means a submitted inverted-looking `yearTo` never wrongly nulls `yearFrom` when "Present" is going to discard it anyway):

```ts
let yearToPresent = e.yearToPresent === true;
if (yearToPresent) {
  yearTo = null;
}
```

placed immediately after `let yearTo = toNullableYear(e.yearTo);`, and then, after the existing inverted-range `if` block:

```ts
if (yearToPresent && yearFrom == null) {
  yearToPresent = false;
}
```

Add `yearToPresent` to the returned object. The existing blank-entry filter (`.filter(...)`, checking `makeId`/`model`/`variant`/`yearFrom`/`yearTo`) needs no change — by the time it runs, `yearToPresent` is only ever `true` when `yearFrom` is already non-null, so it never changes whether an entry counts as blank.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/lib/item-fitments.test.ts tests/lib/stock-list.test.ts tests/lib/items.test.ts tests/lib/car-makes.test.ts tests/api/makes.test.ts`
Expected: all PASS. If a DB-backed test in these files fails with a connection error rather than an assertion mismatch, that is the pre-existing no-local-Supabase-instance gap (see Task 1 Step 2) — confirm it's a connection error, not an assertion failure your change caused, and proceed.

- [ ] **Step 5: Run the project's typecheck to catch any missed literal**

Run: `npx tsc --noEmit`
Expected: the same single pre-existing `app/layout.tsx(20,50): error TS2304: Cannot find name 'LayoutProps'` this repo already has on `main`, and nothing else. Any other error names an object literal that still needs `yearToPresent` — fix it and re-run until only that one line remains.

- [ ] **Step 6: Commit**

```bash
git add lib/item-fitments.ts tests/lib/item-fitments.test.ts tests/lib/stock-list.test.ts tests/lib/items.test.ts tests/lib/car-makes.test.ts tests/api/makes.test.ts
git commit -m "feat: thread yearToPresent through lib/item-fitments.ts"
```

---

### Task 3: "Present" in the fitment tag editor

**Files:**
- Modify: `app/(dashboard)/items/fitment-tag-editor.tsx`
- Modify: `app/(dashboard)/items/[id]/edit/page.tsx`
- Modify: `tests/components/fitment-tag-editor.test.tsx`

**Interfaces:**
- Consumes: Task 2's `ItemFitment.yearToPresent`/`FitmentInput.yearToPresent`, `formatFitment`.
- Produces: `FitmentChip.yearToPresent: boolean`, consumed by the hidden serialized field Task 2's `parseFitmentsJson` reads back.

- [ ] **Step 1: Write the failing tests**

Add to `tests/components/fitment-tag-editor.test.tsx`:

```tsx
test("typing P into Year-to marks the fitment Present, rendering \"<Year-from>–Present\"", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2015" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "P" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));

  expect(screen.getByText(/2015–Present/)).toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: 2015, yearTo: null, yearToPresent: true }]);
});

test("Year-to accepts lowercase p with surrounding whitespace, same as uppercase P", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2015" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: " p " } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));

  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: 2015, yearTo: null, yearToPresent: true }]);
});

test("Present with no Year-from is refused, same convention as an inverted year range", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "P" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));

  expect(screen.queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([]);
});

test("the Year-to input is a plain text field, not a number field, so it can accept P", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  expect(screen.getByLabelText(/year to/i)).toHaveAttribute("type", "text");
});

test("a Present year does not exempt a Make + Model duplicate", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2015, yearTo: 2018, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2020" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "P" } });

  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(1);
});
```

Update the existing `"both Year inputs carry the same 1900..next-year bounds the old single Year field had"` test (currently lines 90-98) to check only Year-from, since Year-to drops `min`/`max`:

```ts
test("Year-from carries the same 1900..next-year bounds the old single Year field had", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  const input = screen.getByLabelText(/year from/i);
  expect(input).toHaveAttribute("min", "1900");
  expect(input).toHaveAttribute("max", String(new Date().getFullYear() + 1));
});
```

Every pre-existing `FitmentChip` literal in `initialFitments` props and every `toEqual`/`toHaveLength`-checked hidden-field object in this file needs `yearToPresent: false` added (the ones at lines 9, 21, 165, 197, 214, 228, 241, 255, 266, 272 and every serialized-output `toEqual` at lines 21, 42, 53, 63, 87, 108, 113, 138, 170, 266 — do this now, in this same step, matching Task 2's convention).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/components/fitment-tag-editor.test.tsx`
Expected: the 5 new tests FAIL (no "Present" handling exists yet, and the Year-to input is still `type="number"` — note a real browser rejects a non-numeric keystroke on `type="number"`, but jsdom's `fireEvent.change` does not enforce that, so these fail on behavior, not on the keystroke being rejected). The updated bounds test and the literal-updated pre-existing tests should still PASS.

- [ ] **Step 3: Implement in `app/(dashboard)/items/fitment-tag-editor.tsx`**

Add `yearToPresent: boolean;` to the `FitmentChip` interface (line 18-26, after `yearTo`).

Change the Year-to `<Input>` (currently lines 289-302) from `type="number"` to `type="text"`, and drop its `min={MIN_YEAR}`/`max={MAX_YEAR}` attributes (meaningless on a text input).

In `handleAdd` (line 100), add a helper and a guard. Immediately before the function (or inline at its top), compute:

```ts
const yearToIsPresent = /^p$/i.test(yearTo.trim());
```

Add this as a guard immediately after the existing inverted-range guard (after the block ending at line 117), before the mirroring logic:

```ts
// "Present" needs a known start — refused the same way an inverted
// range is: silent no-op, values left in place to correct.
if (yearToIsPresent && !yearFrom) {
  return;
}
```

Change the chip construction (lines 135-145) to:

```ts
setChips((prev) => [
  ...prev,
  {
    key: crypto.randomUUID(),
    makeId: makeId || null,
    model: model.trim() || null,
    variant: variant.trim() || null,
    yearFrom: toNullableNumber(effectiveYearFrom),
    yearTo: yearToIsPresent ? null : toNullableNumber(effectiveYearTo),
    yearToPresent: yearToIsPresent,
  },
]);
```

(The existing mirroring block above this, lines 127-133, needs no change: when `yearToIsPresent` is true, `yearTo` — the raw string "P" — is truthy, so neither mirroring branch fires, exactly as when any other real value is present in both fields.)

Add `yearToPresent: chip.yearToPresent,` to both places the chip's fields are read for display/serialization: the `serialized` mapping (line ~175-184) and the `formatFitment` call inside the chip-rendering map (line ~193-199).

- [ ] **Step 4: Update `app/(dashboard)/items/[id]/edit/page.tsx`**

In the `initialFitments` mapping's `else` branch (currently lines 190-198), add `yearToPresent: fitment.yearToPresent,` after `yearTo: fitment.yearTo,`. (The `fromError` branch above it already spreads `...fitment`, a `FitmentInput`, so it carries `yearToPresent` automatically once Task 2 lands — no change needed there. Confirm the same is true of `app/(dashboard)/items/new/page.tsx`'s equivalent error-redisplay mapping; it also uses `...fitment` spread, so it needs no edit either — just read it to confirm before moving on.)

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/components/fitment-tag-editor.test.tsx`
Expected: all tests PASS.

- [ ] **Step 6: Run the full test suite and typecheck**

Run: `npm test`
Expected: the same pre-existing DB-connectivity failures as this branch's prior task (28 failed test files / unrelated to this change) and otherwise all PASS — compare the failing-file list against the prior task's ledger entry to confirm no new file joined it.

Run: `npx tsc --noEmit`
Expected: only the one pre-existing `LayoutProps` error.

- [ ] **Step 7: Commit**

```bash
git add "app/(dashboard)/items/fitment-tag-editor.tsx" "app/(dashboard)/items/[id]/edit/page.tsx" tests/components/fitment-tag-editor.test.tsx
git commit -m "feat: let a vehicle fitment's Year-to be marked Present"
```
