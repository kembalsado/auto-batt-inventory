# Fitment Duplicate Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Block adding a second vehicle-fitment tag to an item when its Make + Model already matches a tag already on the item, so "Honda Civic" can't be tagged twice on the same item.

**Architecture:** Single client component change. `FitmentTagEditor` already holds the full chip list and the pending add-row in local state; add a derived `isDuplicate` boolean computed from both on every render, use it to disable the Add button and short-circuit `handleAdd`, and show inline text when it's true.

**Tech Stack:** React (client component), Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-04-fitment-duplicate-check-design.md`

## Global Constraints

- No database or server-side change — `item_fitments.model`/`variant` remain free text (per the existing fitment design's non-goal on lookup tables). This is a client-side editor guard only.
- Duplicate key is Make + Model only. Variant and Year range do not exempt a match (confirmed design decision).
- Model comparison is case/whitespace-insensitive.

## Review Focus

- Case/whitespace variants of the same Model text (" CIVIC ", "civic") must still be caught as a duplicate of "Civic".
- A different Variant or Year range on the pending add-row must NOT exempt it from the duplicate block when Make + Model match.
- No Make selected (`null`) plus the same Model text must still be caught as a duplicate against another chip that also has no Make.
- Enter-to-add (`handleAddKeyDown` → `handleAdd`) must also be blocked, not just the Add button's `disabled` attribute — Enter calls `handleAdd` directly.
- Removing the conflicting chip must re-enable adding the same Make + Model again (the check is derived from current state, not cached).

---

### Task 1: Block duplicate Make+Model fitment tags

**Files:**
- Modify: `app/(dashboard)/items/fitment-tag-editor.tsx`
- Test: `tests/components/fitment-tag-editor.test.tsx`

**Interfaces:**
- Consumes: existing `FitmentChip` shape (`key, id?, makeId: string | null, model: string | null, variant: string | null, yearFrom: number | null, yearTo: number | null`), existing `chips`/`makeId`/`model` state, existing `canAdd`, `handleAdd`, `handleAddKeyDown` in this file.
- Produces: `normalizeModel(value: string | null): string` and `isDuplicate: boolean`, both local to this component — no other file reads them.

- [ ] **Step 1: Write the failing tests**

Add to `tests/components/fitment-tag-editor.test.tsx` (reuses the file's existing `makes = [{ id: "m1", name: "Toyota" }]`):

```tsx
test("Add is blocked, with a visible message, when Make + Model matches an existing chip case/whitespace-insensitively, even with a different Variant and Year", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: "E", yearFrom: 2015, yearTo: 2018 }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: " VIOS " } });
  fireEvent.change(screen.getByLabelText(/variant/i), { target: { value: "G" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2020" } });

  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();
  expect(screen.getByText(/already added/i)).toBeInTheDocument();

  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(1);
});

test("Enter in the Model input does not add a duplicate chip either, since it calls handleAdd directly", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  const model = screen.getByLabelText(/model/i);
  fireEvent.change(model, { target: { value: "Vios" } });
  fireEvent.keyDown(model, { key: "Enter" });

  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(1);
});

test("a different Model under the same Make is not blocked", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Innova" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(2);
});

test("the same Model text under no Make matches an existing no-Make chip, and is not blocked when Make differs", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: null, model: "Vios", variant: null, yearFrom: null, yearTo: null }]} />
  );
  // No Make selected + same Model text as the existing no-Make chip: blocked.
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();

  // Picking a Make exempts it, since Make no longer matches (null !== "m1").
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeEnabled();
});

test("removing the conflicting chip re-enables adding the same Make + Model", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: /remove/i }));
  expect(screen.getByRole("button", { name: /add/i })).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null }]);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/components/fitment-tag-editor.test.tsx`
Expected: the 5 new tests FAIL (duplicate add is not yet blocked / no "already added" text exists); all pre-existing tests in this file still PASS.

- [ ] **Step 3: Implement the duplicate check in `app/(dashboard)/items/fitment-tag-editor.tsx`**

Add, near `toNullableNumber` (line 44):

```ts
function normalizeModel(value: string | null): string {
  return (value ?? "").trim().toLowerCase();
}
```

Inside the component, after `canAdd` (line 80), add:

```ts
const isDuplicate = chips.some(
  (chip) => chip.makeId === (makeId || null) && normalizeModel(chip.model) === normalizeModel(model)
);
```

In `handleAdd` (line 82), add a guard immediately after the existing `if (!canAdd) { return; }`:

```ts
if (isDuplicate) {
  return;
}
```

Change the Add button's `disabled` (line 282) from `disabled={!canAdd}` to `disabled={!canAdd || isDuplicate}`.

Below the add-row `<div className="flex flex-wrap items-end gap-2">...</div>` (closes at line 285), add:

```tsx
{canAdd && isDuplicate && (
  <p className="text-sm text-destructive">This vehicle is already added.</p>
)}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/components/fitment-tag-editor.test.tsx`
Expected: all tests in this file PASS, including the 5 new ones.

- [ ] **Step 5: Run the full test suite to check for regressions**

Run: `npm test`
Expected: all tests PASS.

- [ ] **Step 6: Commit**

```bash
git add app/\(dashboard\)/items/fitment-tag-editor.tsx tests/components/fitment-tag-editor.test.tsx
git commit -m "feat: block duplicate Make+Model vehicle fitment tags on an item"
```
