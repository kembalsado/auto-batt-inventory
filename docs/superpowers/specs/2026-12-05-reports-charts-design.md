# Reports page charts — design

## Intent / why

The owner's boss wants "a chart" on the Reports page. Neither the owner nor the
boss has specified exactly what the chart should show — this design picks a
concrete, defensible default (money trend + top sellers) rather than leaving
the ask unimplemented, since both chart types are answerable from the Reports
data model that already exists.

## Goals

- Add two charts to the Reports page, Month and Year views only:
  1. **Cash-flow trend** — Purchases vs. Stock-out value across the days/months
     already shown in the existing breakdown table.
  2. **Top movers** — the items with the highest stock-out value in the viewed
     period.
- Charts are visually consistent with the app's existing brand (green/gold)
  and interaction conventions, reviewed against the `dataviz` skill's form/
  color/interaction rules and the `ui-ux-pro-max` skill's chart-domain
  guidance.
- Charts work on touch devices (tap reveals the tooltip, not hover-only).
- Charts are excluded from print — both literal browser printing and the
  page's own "Print" button — via the project's existing `print:hidden`
  convention.

## Non-goals

- PDF/Excel export routes (`app/api/reports/pdf`, `app/api/reports/excel`)
  gaining chart rendering — they stay table-only, unchanged.
- A chart on Day view — it already has a full per-item activity list; a chart
  there would duplicate it, not add information.
- Dark-mode-specific chart theming — the app ships an unused `.dark` CSS class
  but has no theme toggle wired up anywhere, so there is no dark mode to
  design for yet.
- Ranking "top movers" by quantity. Items are tracked in mixed units (pcs,
  sets, etc.), so summed quantities across different items aren't comparable.
  Value (₱) always is.

## Anti-goals

(Would make this a failure even if it technically renders.)

- A chart that only responds to mouse hover — most of this app's real usage
  is plausibly tablet/phone at a counter, and a hover-only tooltip is
  invisible there.
- Pulling in a charting library for two simple chart shapes, when the project
  explicitly avoids client JS on this page today.
- A chart whose numbers can drift from the table below it. The trend chart
  must be computed from the exact same totals the table already renders, not
  a parallel query that could disagree with it.

## Constraints

- Next.js 16 App Router / React 19, Server Components by default. The Reports
  page today is deliberately zero client JS (`page.tsx`'s own docstring:
  "plain `<Link>`s, no client JS, no component state"). A chart with a
  tap/hover tooltip necessarily needs a small client boundary — kept to just
  the two new chart components, nothing else on the page.
- No charting library in the project (checked `package.json`).
- The brand's actual hex values (`--color-brand-green: #15502f`,
  `--color-brand-gold-dark: #7a5313`) **fail** `dataviz`'s categorical
  palette validator as a chart pair (too dark / too low chroma to read as
  distinct colors, ΔE 6.3 protan / 14.4 normal — both below the required
  floors). A separate, validated pair is needed for the chart marks
  specifically; brand hex stays as-is for text/icons/buttons.
- Items move through `movement_allocations`, readable only via the
  service-role admin client (established in `getStockOutValueByDate`).
  Per-item cost aggregation must join through `stock_movements` the same way,
  to correctly exclude voided sales.

## Approaches considered

**Chart rendering technology:**

1. **Hand-rolled SVG, as a small client component.** *(Chosen.)* Two chart
   shapes (a 2-series line, a ranked horizontal bar) are simple enough to
   draw directly with `<svg>`. Keeps the added client bundle to exactly what
   these two charts need, consistent with the page's existing "no
   unnecessary client JS" pattern.
2. **A charting library** (Recharts, visx, etc.). Rejected — handles
   responsive sizing/tooltips for free, but is a new dependency for a page
   that currently has none, for a job two hand-rolled components cover fully.

**Top-movers data:**

1. **A new aggregation function, `getTopMoversByDateRange`, in
   `lib/reports.ts`.** *(Chosen.)* Mirrors `getStockOutValueByDate`'s
   existing two-step, paged, application-joined shape (OUT movements in
   range → their `movement_allocations`), just grouped by `item_id` instead
   of by date, and only resolves item names for the top N after ranking.
2. **Reuse `getItemActivityByDateRange` and aggregate in the page.** Rejected
   — that function fetches every individual movement and allocation row
   across the whole range (for the per-item/per-movement drill-down it's
   built for), which is far more data over the wire than a top-N ranking
   needs.

## Decided design

### Data layer — `lib/reports.ts`

New function:

```ts
export interface TopMover {
  itemId: string;
  sku: string;
  name: string;
  stockOutValue: number;
}

export async function getTopMoversByDateRange(
  supabase: SupabaseClient,
  adminSupabase: SupabaseClient,
  startDate: string,
  endDate: string,
  limit = 5
): Promise<TopMover[]>
```

- Fetches non-voided OUT movements in `[startDate, endDate]` (`id, item_id`),
  paged via the existing `fetchAllPages`.
- Fetches `movement_allocations` for those movement ids via `adminSupabase`,
  paged/chunked via the existing `fetchAllForIds` — same as
  `getStockOutValueByDate`.
- Sums `qty_allocated * unit_cost_at_allocation` per `item_id` (not per date).
- Sorts descending, takes the top `limit`, then resolves `sku`/`name` for only
  those items (not the whole item table).
- Returns `[]` when no OUT movement falls in range — same "no entry means
  nothing happened" convention as the file's other functions.

### Page wiring — `app/(dashboard)/reports/page.tsx`

- Month/Year branches add `getTopMoversByDateRange` (same `startDate`/
  `endDate` the view already computes) to the existing `Promise.all`.
- The trend chart takes no new query — it renders `report.days` (Month view)
  or `report.months` (Year view), the exact arrays `ReportTable` already
  renders, so it can never disagree with the table.

### New components (`app/(dashboard)/reports/`, alongside `report-table.tsx`)

- **`report-trend-chart.tsx`** — `"use client"`. Line chart, two series:
  Purchases (solid line) and Stock-out value (dashed line) — distinct line
  style as well as color, per the line-chart accessibility rule ("never
  distinguish series by hue alone"). Legend (2 series, always shown).
  Crosshair + tooltip on hover **and** tap. Y-axis gridlines recessive
  (light gray), ticks and tooltip values formatted via the existing
  `formatCurrency` — **no currency symbol**: every other money display on
  this page (`report-table.tsx`, the stat tiles, `item-activity-list.tsx`)
  renders `formatCurrency()` bare (e.g. `"15,000.00"`, never `"₱15,000.00"`
  — confirmed in `lib/format.ts`, which has no symbol in it at all), and the
  chart must match rather than become the one place on the page that adds
  one.
- **`top-movers-chart.tsx`** — `"use client"`. Horizontal bar chart, bars
  sorted descending by value, direct value labels on each bar (same bare
  `formatCurrency()` convention as above, no symbol), **gold fill**
  (`#c9960f`) — not green. The trend chart directly above it already
  teaches green = Purchases / gold = Stock-out value (matching the stat
  tiles' own `ArrowDownToLine`/green and `ArrowUpFromLine`/gold icons), and
  Top Movers ranks by stock-out value, so it must carry the color that
  already means that, not the one that means Purchases. This is a ranking
  encoding (length = value), not per-item identity — the top-5 set changes
  every period, so no hue is assigned per item — but the one color it does
  use has to agree with the metric it's charting. Tap/hover tooltip with
  the exact value. Empty state ("No sales in this period") when the list is
  empty.
- Both wrapped in `print:hidden`, matching the existing convention
  (`stock-list/print-button.tsx`, `reports/print-export-button.tsx`) — hides
  them from literal browser printing (Ctrl+P) and from the page's own
  "Print" button (which opens the inline PDF route — already chart-free,
  since that's a separate `react-pdf` render untouched by this change).

### Color

The brand's own hex values fail the categorical-pair checks (see
Constraints), so the chart marks use a separate, validated pair from the
same green/gold families — run through `dataviz`'s
`scripts/validate_palette.js`:

- `#1e8f52` (green) — Purchases line.
- `#c9960f` (gold) — Stock-out value line / Top-movers bars (Top Movers
  ranks by stock-out value, so it carries that series' color — see the
  component spec above).

Validator result for this pair (light mode): lightness band PASS, chroma
floor PASS, CVD separation PASS (ΔE 9.3 protan / 20.4 normal, both above the
required floors), contrast-vs-surface WARN — satisfied by the required
"relief": every chart ships direct value labels, and the existing breakdown
table (unchanged) sits immediately below both charts as the exact-numbers
view.

Axis ticks, gridlines, and tooltip text stay in the existing
`muted-foreground`/`brand-ink` tokens — never the series color — per
dataviz's "text wears text tokens" rule.

### Placement

Inserted between the stat-tile grid and `ReportTable`, Month/Year views only:
stat tiles → **trend chart** → **top-movers chart** → breakdown table (table
unchanged, satisfying the "a table view exists" accessibility requirement for
free, since it was already there).

### Interaction

- Tooltip opens on tap or hover — not hover-only — since this page is
  plausibly used on a tablet/phone.
- Hit targets sized larger than the visual mark, per `dataviz`'s interaction
  spec.

## What's left to the builder

- Exact SVG dimensions, responsive breakpoints, axis tick density/thinning
  rules, and tooltip positioning math.
- Test coverage for `getTopMoversByDateRange`, mirroring the existing
  patterns in `tests/lib/reports.test.ts` for the file's other aggregation
  functions (paging/chunking behavior, voided-movement exclusion, empty
  range).
- Exact empty-state copy for the top-movers chart.
