# Vehicle fitment duplicate check — design

## Intent

In the Add/Edit Item fitment editor (`app/(dashboard)/items/fitment-tag-editor.tsx`),
a user can click Add twice with the same Make + Model and get two identical
fitment tags on one item (e.g. two "Honda Civic" badges). Nothing today stops
this — `canAdd` (line 80) only checks that the add-row isn't entirely blank.

This adds a check that blocks adding a fitment tag whose Make + Model already
exists on the item, so the same vehicle can't be tagged twice.

## Goals

- Block adding a new fitment chip when a chip with the same Make + Model is
  already in the item's tag list (chips already saved, and chips added
  earlier in the same editing session).
- Model comparison is case/whitespace-insensitive ("Civic" = "civic " = "CIVIC").
- Give visible feedback when blocked, not a silent no-op.

## Non-goals

- No database constraint change. `item_fitments.model`/`variant` stay free
  text per the existing fitment design doc's non-goal on lookup tables —
  this is a client-side editor guard only, same as the inverted-year-range
  guard already in this component.
- Not keyed on Variant or Year: per your call, same Make + Model blocks the
  second tag even if Variant or Year range differs. (A part that fits two
  Civic generations with different batteries would need to be represented
  as separate items, or a single fitment with a wider year range — not two
  fitment tags on the same item.)
- Category duplicate handling is untouched — `categories.name` already has
  a DB unique constraint and a friendly "That category already exists"
  message on the Categories admin page; this task doesn't touch it.

## Approach

Add a duplicate check in `fitment-tag-editor.tsx`:

- Compute whether the current add-row (`makeId`, trimmed+lowercased `model`)
  matches any existing chip's (`makeId`, trimmed+lowercased `model`).
- When it matches: disable the Add button (alongside the existing `canAdd`
  condition) and show inline text under the add-row, e.g. "This vehicle is
  already added." `handleAdd` also re-checks and no-ops, mirroring the
  inverted-year-range guard, so Enter-to-add in a text field can't bypass it.
- `makeId === ""` (no make picked) and `model === ""` (no model typed) are
  each compared as their own value, consistent with how chips already store
  `null` for an empty make/model — two blank-make, blank-model, same-variant
  rows would also be caught, which is fine since nothing else about the tag
  identifies the vehicle.

## Left to the builder

- Exact wording/placement of the inline "already added" message.
- Whether removing a chip or changing Make/Model in the add-row re-evaluates
  the check live (it should, as a natural consequence of computing it from
  current state on every render).
