# Item vehicle fitment tags — design

## Intent and the why

Today an item (e.g. a battery or oil filter) carries exactly one Make,
Model, Variant, and Year, stored directly on the `items` row
(`make_id`, `model`, `variant`, `year` — added in migration `0017`). In
practice, one battery or filter SKU often fits several different
vehicles, and the catalogue already has no clean way to express that.
The workaround in production data today: the "Bosch Oil Filter C110"
item has its `model` column set to the literal string `"Wigo Vios
Avanza Veloz Ertiga"` — five vehicle names crammed into one free-text
field because there's nowhere else to put them.

The goal is to replace that workaround with real **vehicle fitment
tags**: an item can be tagged with any number of (Make, Model, Variant,
Year-range) combinations, each added as its own clean entry rather than
mashed into one string. This is purely a cataloguing change. The
stated end goal — a global search where typing "Battery Nissan Terra"
surfaces every item tagged for a Nissan Terra — is **explicitly out of
scope** for this piece of work; it's the reason the data needs to be
structured this way, not something this design builds.

## Goals

- An item can have zero, one, or many vehicle fitment tags.
- Each tag is one complete, atomic unit: Make + Model + optional
  Variant + a Year range (`year_from`..`year_to`; a single-year fitment
  sets both to the same value). Not independent multi-selects per
  field — see **Approaches** for why.
- Adding/removing tags happens on the existing Add Item / Edit Item
  forms, as part of the same save, the same way every other field on
  those forms works today.
- Every existing surface that currently reads the single `vehicle`
  string keeps working, now reading from the tag list instead:
  Items list, Stock List (+ its PDF/Excel exports), and the item detail
  page.
- List/table views (Items list, Stock List and its exports) show the
  **first tag added, plus a count of how many more** (e.g. "Toyota
  Wigo +4") rather than every tag inline. The item detail page shows
  the full list.
- Existing items' single make/model/variant/year carry forward as that
  item's one fitment tag — nothing an existing user has already
  entered is lost or needs re-entering.

## Non-goals

- Building the global search itself. This design only makes the data
  shape search-able later; no search UI or query is part of this work.
- Turning Model/Variant into real lookup tables (like `car_makes`
  already is). They stay free-text with `<datalist>` autocomplete,
  exactly like today — just scoped per-tag instead of per-item. Revisit
  this if/when the search work needs cleaner matching.
- A "primary" tag concept the user explicitly picks. "First tag" means
  whichever was added first (oldest `created_at`), full stop.
- Any change to how Stock List/Reports compute cost or quantity totals.
  Fitment tags are purely descriptive metadata on an item, same as
  Make/Model/Variant/Year are today.

## Anti-goals

- A tag editor that silently produces fitments nobody actually checked
  (the cross-product problem independent Make/Model/Year multi-selects
  would create — see **Approaches**). Every tag must be something the
  person adding it explicitly entered as one unit.
- Losing the compactness of today's list views. A battery with 10
  fitments must not turn the Items list or Stock List into a
  horizontally-scrolling mess — hence "first tag + count," not "all
  tags inline."
- A migration that drops or silently discards any existing item's
  vehicle data.

## Constraints

- The `vehicle` string is read in exactly four places today, all via
  the same derivation (`[make, model, variant, year].filter(Boolean
  ).join(" ")`), confirmed in `lib/reports.ts:567-568,744-745` and
  `lib/stock-list.ts:198-199` (joined), and field-by-field on
  `app/(dashboard)/items/[id]/page.tsx:138-159`. `lib/stock-list.ts`'s
  `StockListRow.vehicle` is the single shared shape the Stock List
  page, Items list, and both PDF/Excel export routes all render — so
  fixing it there fixes every one of those surfaces at once.
- Items-list and Stock-list search (`items-table.tsx`,
  `stock-list-table.tsx`) is plain client-side
  `.toLowerCase().includes()` against `row.vehicle` today. Once display
  truncates to "first tag + count," search must not regress to only
  matching the first tag — someone filtering for "Terra" must still
  find a battery whose Nissan Terra tag is its 3rd of 5. This means
  `StockListRow` needs the display string and a separate full-text
  field to search against (see **What's left to the builder**).
- The Add/Edit Item forms (`app/(dashboard)/items/new/page.tsx`,
  `app/(dashboard)/items/[id]/edit/page.tsx`) are plain server-rendered
  forms using Server Actions — no client-side form state today. "Add a
  tag, see it appear as a chip, remove it before saving" is inherently
  interactive and can't be done with that pattern alone; the tag editor
  portion of these forms needs to become a small client component (see
  **What's left to the builder**).
- A new table needs its own explicit grants migration — Supabase's
  local stack only auto-grants on tables that existed at initial setup
  (per `0018_car_makes_grants.sql`'s docstring, which hit exactly this
  bug for `car_makes`). Skipping this reproduces that bug for
  `item_fitments`.

## Approaches

**Independent multi-select per field** (pick several Makes, several
Models, several Years separately on one item) was the first framing in
conversation, but it was ruled out: it cross-multiplies, so Make =
{Toyota, Nissan} × Model = {Vios, Terra} silently produces "Toyota
Terra" and "Nissan Vios" — vehicles nobody actually confirmed the part
fits. Rejected as the anti-goal above states.

Between the two remaining shapes for storing fitment data:

1. **New relational table, `item_fitments`** (one row per tag: `item_id`
   FK, `make_id` FK to `car_makes`, `model` text, `variant` text
   nullable, `year_from` int, `year_to` int). Matches every other
   relationship already in this schema — `car_makes` and `categories`
   are real tables with RLS, not blobs. A future global search can run
   an ordinary `WHERE` across make/model/year. Each tag is independently
   queryable, filterable, deletable.
2. **JSONB array column on `items`** (e.g. `items.fitments jsonb`
   holding `[{makeId, model, variant, yearFrom, yearTo}, ...]`). Avoids
   a migration and a join. But: no FK integrity to `car_makes` (a
   renamed/deleted make silently orphans array entries instead of being
   caught by the database), inconsistent with this project's per-table
   RLS convention, and meaningfully harder for the planned global search
   to query efficiently (`jsonb` containment/array queries vs. a plain
   indexed column).

**Picked: (1), the relational table.** It's the only shape that fits
both this schema's existing conventions and the stated reason for doing
this work at all (making the data searchable later).

## Decided (from the conversation)

- A tag is one atomic unit: Make + Model + optional Variant + Year
  range. Added one at a time, not assembled from independent
  multi-selects.
- Year is a range (`year_from`..`year_to`), not a single value — a
  fitment spanning five model years is one tag, not five.
- List/table views show the first tag added plus a count of how many
  more (e.g. "Toyota Wigo +4"); the item detail page shows every tag.

## What's left to the builder

**Schema** (new migration(s), following the numbering and conventions
above):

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
```

- `make_id` is nullable, deliberately — matching `items.make_id`'s
  existing nullability (`0017_items_vehicle_columns.sql`). Today a user
  can save an item with `model` set and Make left blank, and the
  motivating "Bosch Oil Filter C110" example is exactly that shape
  (`model` holds five vehicle names, `make_id` unset). A `not null`
  constraint here would both make the backfill fail outright for any
  such row (violating the anti-goal that no existing item's vehicle
  data gets silently dropped) and force every *new* tag to require a
  Make the old per-item fields never required. Keep the same
  optionality forward.
- Backfill creates one `item_fitments` row for every item with at
  least one non-null vehicle field, `make_id` included when set and
  left null otherwise — the same "whatever was there carries forward
  unchanged" rule, just no longer gated on Make being present.
- `on delete cascade` from `items` is deliberate and differs from
  `batches`/`stock_movements` (which reference `items` with no
  cascade, per `lib/items.ts`'s `deleteItem` docstring): a fitment tag
  has no meaning independent of its item, unlike stock history, which
  is kept as a historical record. Confirm this doesn't conflict with
  whatever the in-flight `delete-item-cascade` work
  (`docs/superpowers/plans/2026-11-23-delete-item-cascade.md`) is
  already deciding about item deletion — check that doc before writing
  this migration, since both touch the same `ON DELETE` behavior on
  tables referencing `items`.
- RLS: mirror `items` (any authenticated user can select/insert/
  update/delete — `0005_items_rls.sql`, `0020_items_delete_rls.sql`),
  **not** `car_makes`/`categories`'s owner-only update/delete
  (`0019`). Fitments are edited through the same Add/Edit Item forms
  any authenticated user already uses to edit everything else about an
  item; there's no reason tags should be more locked down than the
  Model/Variant/Year they replace.
  - Needs its own explicit grants migration (`grant select, insert,
    update, delete on item_fitments to authenticated, service_role;`),
    same reasoning as `0018_car_makes_grants.sql`.
- `make_id`/`model`/`variant`/`year` stay on `items` through this
  migration (don't drop them yet) long enough to backfill: for every
  item with at least one non-null vehicle field, insert one
  `item_fitments` row from it (`year_from = year_to = year`). Drop the
  four old columns only after backfill runs clean — in the same
  migration or a clearly-sequenced follow-up, the builder's call.

**`lib/item-fitments.ts`** (new, mirroring `lib/car-makes.ts`'s shape):
CRUD functions — `listFitmentsForItem`, `addFitment`, `removeFitment` —
plus whatever bulk-fetch shape `lib/stock-list.ts` and `lib/reports.ts`
need to join fitments across many items in one query each (both already
do this exact bulk-join pattern for `car_makes`/`categories` today;
follow the same shape rather than N+1 per-item calls).

**`lib/stock-list.ts`**: `StockListRow` needs two fields where it has
one today — e.g. `vehicle: string` (first tag, formatted the same way
the current join does: `[make, model, variant, "yearFrom–yearTo" or
single year].filter(Boolean).join(" ")`, plus `"  +N"` when more than
one tag exists) and something like `vehicleSearchText: string` (every
tag's formatted string, space- or comma-joined) that
`items-table.tsx`/`stock-list-table.tsx` filter against instead of
`vehicle`. Zero tags keeps today's `"—"` fallback.

**`lib/reports.ts`**: same first-tag-plus-count treatment for the
`vehicle` field `getItemActivityByDate`/`getItemActivityByDateRange`
already build per item (used by the Day/Month Excel and PDF exports).

**Add/Edit Item forms**: replace the single Make/Model/Variant/Year
block with a small tag editor — a client component holding an
in-progress list of fitments (Make select + Model input w/ datalist +
Variant input w/ datalist + Year-from/Year-to number inputs + an "Add"
button that appends a removable chip), serialized into the existing
form submission (e.g. a hidden JSON input, or indexed field names) for
the Server Action to parse and write via `lib/item-fitments.ts`. That
same serialized shape must also round-trip through this form's
existing error-redirect path — `addItem` recovers from a duplicate-SKU
or missing-fields error by redirecting back with every raw field value
carried in the URL's search params so the form re-renders with what
the user typed (`buildErrorRedirectParams`,
`app/(dashboard)/items/new/page.tsx:32-37`). A half-entered tag list
needs the same treatment, or a save error silently discards every tag
the user had already added before hitting submit. Model/
Variant autocomplete source (`listDistinctModelsAndVariants`,
`lib/items.ts:251-277`) needs to read from `item_fitments` instead of
`items` once the old columns are gone.

**Item detail page** (`app/(dashboard)/items/[id]/page.tsx:131-162`):
replace the single Make/Model/Variant/Year `<dl>` block with the full
list of fitment tags for that item.

**Not decided here, builder's call**: exact serialization format for
submitting N tags through one form POST; whether `addFitment`/
`removeFitment` get their own audit-log actions or ride along under the
existing `item.updated` entry (the rest of this form's fields don't get
individual audit actions, so bundling is consistent, but flag if that
feels wrong once the editor is built).
