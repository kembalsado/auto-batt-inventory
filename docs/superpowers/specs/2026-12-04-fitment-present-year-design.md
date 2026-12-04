# "Present" as a vehicle fitment's Year-to — design

## Intent

A vehicle fitment tag (Make + Model + Variant + Year range) on an item has
no way to say "this vehicle is still in current production." Today
leaving Year-to blank doesn't mean that — it mirrors Year-from into a
single-year entry. A user must type "P" (case-insensitive) into Year-to to
mark the fitment as open-ended, rendering as e.g. "2015–Present" — a tag
that never goes stale as calendar years pass, unlike typing this year's
number by hand.

## Goals

- Typing "p"/"P" (optionally with surrounding whitespace) into Year-to
  marks the fitment as ongoing instead of a specific end year.
- Displayed as `"<Year-from>–Present"` (e.g. "2015–Present").
- Persisted distinctly from any specific year, so it is correct forever —
  never a number that needs editing again next year.
- Year-from is required when Year-to is "Present" — an open-ended range
  needs a known start. A "Present" with no Year-from is refused the same
  way an inverted year range already is: a silent no-op in the editor,
  values left in place for the user to correct (see `handleAdd`'s existing
  guard in `fitment-tag-editor.tsx:93-95`).

## Non-goals

- Not changing how an ordinary numeric single-year fitment displays
  (`yearFrom === yearTo` still renders as just the year, e.g. "2018").
- Not adding a database CHECK constraint tying `year_to_present` to
  `year_from`/`year_to` — matches the existing precedent that the
  inverted-range rule also lives only in the app layer
  (`parseFitmentsJson`'s doc-comment: "the ONLY gate between
  client-controlled JSON and the `item_fitments` rows that get written"),
  not a database constraint. `item_fitments` has none of its own today.
- Not touching the duplicate Make+Model check added in the prior task
  (`isDuplicate` in `fitment-tag-editor.tsx`) — it keys off Make+Model
  only, independent of Year, and this change doesn't alter that.
- Not retroactively marking any existing fitment as "Present." This only
  adds the capability going forward; every existing row gets
  `year_to_present = false` from the migration's column default.

## Anti-goals

A "Present" tag that silently goes stale defeats the entire point — it
must never be rendered or stored as a fixed number that someone has to
remember to update.

## Constraints

- `year_to` stays a plain integer column; the new state lives in an
  additional boolean column alongside it, not as a sentinel value inside
  `year_to` itself (see Approaches — this was decided over the
  alternative of a sentinel number, to avoid a magic value that looks like
  a data bug to anyone querying the table directly, and that would need a
  carve-out from the already-enforced `[1900, currentYear + 1]` bound).
- `parseFitmentsJson` remains the sole server-side gate against a
  hand-crafted POST — the same "Present requires Year-from" rule from the
  editor is re-applied there defensively, mirroring how the inverted-range
  rule already is.

## Approaches

Two ways to represent "Present" were considered:

1. **A new `year_to_present` boolean column** (chosen). Explicit, matches
   this codebase's existing style of dedicated columns/flags over magic
   values (the SKU sequence + lockdown, `is_active`). Cost: `ItemFitment`/
   `FitmentInput`'s shape changes, and roughly 25 call sites across 6 test
   files assert on that shape with strict `toEqual`, each needing
   `yearToPresent: false` added.
2. **A sentinel number in `year_to`** (e.g. 9999) meaning "Present." No
   schema change, no test-literal updates. Rejected: a magic number that
   reads as a data bug to anyone querying the database directly, conflicts
   with the already-enforced max-year bound (would need a carve-out), and
   is the kind of convention a future year-based query silently breaks on
   without knowing it exists.

Chose option 1 for correctness and clarity, accepting the larger
mechanical touch-up.

## Decided how

- Migration `supabase/migrations/0029_item_fitments_year_to_present.sql`:
  `alter table item_fitments add column year_to_present boolean not null
  default false;`. No RLS/grant changes — existing policies already allow
  full CRUD on the table unconditionally.
- `ItemFitment`, `FitmentInput`, and `FitmentChip` (the three fitment
  shapes in `lib/item-fitments.ts` and `fitment-tag-editor.tsx`) each gain
  `yearToPresent: boolean`, **not optional** — every call site must be
  deliberate about it rather than silently defaulting and masking the new
  field. This is why the ~25 existing test literals need updating.
- `fitment-tag-editor.tsx`: the Year-to `<Input>` changes from
  `type="number"` to `type="text"` (a letter can't be typed into a number
  input). Accepted values: empty string, a plain integer string within the
  existing `[1900, currentYear + 1]` bounds, or "p"/"P" (trimmed,
  case-insensitive). The `min`/`max` attributes are dropped (meaningless
  on `type="text"`).
- Mirroring (`handleAdd`'s "a lone Year-from/Year-to gets mirrored into
  the other side" logic): unchanged for the numeric case. "Present" is
  never mirrored into Year-from. A lone "Present" with no Year-from is
  refused — silent no-op, same convention as the existing inverted-range
  guard right above it.
- `formatFitment`: when `yearToPresent` is true, render
  `` `${yearFrom}–Present` ``, or bare `"Present"` if `yearFrom` is `null`
  (defensive fallback for data that reached this some other way than the
  editor — never thrown, just rendered as sensibly as possible).
- `parseFitmentsJson`: accept `yearToPresent` from the submitted JSON,
  coerced to a strict boolean (anything else → `false`). When `true`,
  force `yearTo` to `null` regardless of what else was submitted (the two
  are mutually exclusive). When `true` and `yearFrom` is `null` after its
  own validation, reset `yearToPresent` to `false` — same "can't guess
  which side is wrong, so drop the ambiguous part" convention the
  inverted-range rule already uses.
- `toItemFitment`, `replaceFitmentsForItem`'s insert, and the
  `[id]/edit/page.tsx` fitment-to-chip mapping: thread `year_to_present`/
  `yearToPresent` through exactly like every other column.
- Update the existing test literals across `tests/lib/item-fitments.test.ts`,
  `tests/lib/stock-list.test.ts`, `tests/lib/items.test.ts`,
  `tests/lib/car-makes.test.ts`, `tests/api/makes.test.ts`,
  `tests/db/schema.test.ts`, and `tests/components/fitment-tag-editor.test.tsx`
  to include `yearToPresent: false` (or `year_to_present: false` for the
  raw-row schema test), so the type change doesn't break them. The last
  file wasn't counted in the original ~25 but carries a comparable number
  of `FitmentChip`/serialized-JSON literals — `yearToPresent` being
  non-optional means TypeScript forces all of them to be updated
  regardless.

## Left to the builder

- Exact behavior for a garbled Year-to value (not empty, not "P", not a
  valid year) — mirror the existing silent-no-op convention unless a
  visible message is clearly better.
- Whether to replace the dropped `min`/`max` attributes with inline help
  text (e.g. "Enter a year or P for Present") — cosmetic, implementer's
  call.
