# Reports Page Charts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add two charts (a Purchases-vs-Stock-out-value trend line, and a top-5-movers ranked bar chart) to the Reports page's Month and Year views.

**Architecture:** One new data-aggregation function (`getTopMoversByDateRange`) in the existing `lib/reports.ts`, mirroring that file's established paged/chunked query shape. Two new hand-rolled SVG client components (no charting library) rendered between the existing stat tiles and the existing breakdown table. `page.tsx` wires the new query into its existing `Promise.all` calls and passes data already computed for the table straight into the trend chart, so the two can never disagree.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Vitest + Testing Library (jsdom), Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-05-reports-charts-design.md`

## Global Constraints

- No new npm dependency — both charts are hand-rolled `<svg>`, not a charting library.
- Charts render only for `view === "month"` and `view === "year"` — never `view === "day"`.
- Every rendered money value uses `formatCurrency()` bare, exactly like the rest of this page — **no currency symbol anywhere**, in ticks, labels, or tooltips.
- Chart colors are a dedicated validated pair, not the raw brand hex: `#1e8f52` (green) = Purchases; `#c9960f` (gold) = Stock-out value **and** Top Movers bars (Top Movers ranks by stock-out value, so it carries that series' color).
- Top Movers ranks by stock-out value (₱), never by quantity — items use mixed units, so summed quantities aren't comparable across items.
- Tooltips open on click/tap, not hover-only.
- Both new chart components are wrapped in `print:hidden`, matching the project's existing convention (`stock-list/print-button.tsx`, `reports/print-export-button.tsx`).
- `app/api/reports/pdf` and `app/api/reports/excel` are not touched — exports stay table-only.
- Default top-movers count is 5.

## Review Focus

- An all-zero-value period (e.g. a brand-new month with no purchases or sales yet) must not divide-by-zero when computing the trend chart's y-axis scale — it should render a flat baseline, not throw or produce `NaN` coordinates.
- A top mover with a stock-out value of exactly 0 (e.g. only zero-cost movements occurred) must not divide-by-zero when computing bar width — same risk, same guard, on the other chart.
- Tooltips must actually open on click, not only on `mouseEnter`/hover — hover-only breaks on the tablets/phones this page is plausibly used on. Every interaction test below clicks, not hovers.
- Two items tied on stock-out value in the same period need a deterministic tie-break (e.g. by name) — otherwise ranking order could vary between renders of the same data, which would look like a flickering bug.
- `print:hidden` must actually be present on both new components' root elements — checked directly in each component's own test, not assumed from the wrapper markup.

---

### Task 1: `getTopMoversByDateRange` data layer

**Files:**
- Modify: `lib/reports.ts` (add near the bottom, after `getAnnualReport` and before `parseReportsViewParams`)
- Test: `tests/lib/reports.test.ts` (new `describe("getTopMoversByDateRange", ...)` block, nested inside the file's existing outer `describe("getPurchasesByDate / getStockOutValueByDate", ...)` at line 830's closing brace, so it shares that block's `admin`, `OWNER_ID`, `createdItemIds`, `createdCategoryIds` fixtures)

**Interfaces:**
- Produces:
  ```ts
  export interface TopMover {
    itemId: string;
    sku: string;
    name: string;
    stockOutValue: number;
  }

  export async function getTopMoversByDateRange(
    adminSupabase: SupabaseClient,
    startDate: string,
    endDate: string,
    limit: number = 5
  ): Promise<TopMover[]>
  ```
  Single-client signature (not `supabase` + `adminSupabase`) — matches `getStockOutValueByDate`'s own shape: cost here comes from `movement_allocations.unit_cost_at_allocation` directly, with no `batches_for_viewer` cost-gate dependency, so there's no need for a session client. Resolves `sku`/`name` for only the top `limit` items after ranking, not the whole `items` table. Sorted descending by `stockOutValue`, ties broken by `name` ascending (deterministic — see Review Focus). Returns `[]` when no OUT movement falls in range.

- [ ] **Step 1: Write the failing tests**

Each test below queries its own dedicated month, untouched by any other test anywhere in this file (checked via `grep -oE "202[0-9]-[0-9]{2}" tests/lib/reports.test.ts | sort -u` against the file as it stands before this task — `2026-02`, `2026-03`, `2026-04`, and `2026-05` are all free; `2026-09`, used extensively by the existing `getItemActivityByDateRange` tests, must NOT be reused here). This mirrors the file's own established isolation pattern (see `makeCompositionItem`'s comment at line ~732) — querying a shared month across these tests would let one test's items leak into another's ranked results.

```ts
describe("getTopMoversByDateRange", () => {
  async function makeMoverItem(label: string) {
    const runId = randomUUID().slice(0, 8);
    const category = await createCategory(admin, OWNER_ID, `TopMovers-${label}-${runId}`);
    createdCategoryIds.push(category.id);
    const item = await createItem(admin, OWNER_ID, {
      name: `Top Mover ${label}`,
      categoryId: category.id,
      unit: "pcs",
    });
    createdItemIds.push(item.id);
    return item;
  }

  test("ranks items by stock-out value, descending, across the range", async () => {
    const itemA = await makeMoverItem("A");
    const itemB = await makeMoverItem("B");
    await recordStockIn(admin, OWNER_ID, { itemId: itemA.id, qty: 10, unitCost: 100, batchDate: "2026-02-01" });
    await recordStockOut(admin, OWNER_ID, { itemId: itemA.id, qty: 5, movementDate: "2026-02-05" }); // 500
    await recordStockIn(admin, OWNER_ID, { itemId: itemB.id, qty: 10, unitCost: 10, batchDate: "2026-02-01" });
    await recordStockOut(admin, OWNER_ID, { itemId: itemB.id, qty: 2, movementDate: "2026-02-06" }); // 20

    const result = await getTopMoversByDateRange(admin, "2026-02-01", "2026-02-28");
    expect(result[0]).toMatchObject({ itemId: itemA.id, name: "Top Mover A", stockOutValue: 500 });
    expect(result[1]).toMatchObject({ itemId: itemB.id, name: "Top Mover B", stockOutValue: 20 });
  });

  test("a voided OUT movement contributes nothing, even though its movement_allocations rows still exist", async () => {
    const item = await makeMoverItem("Voided");
    await recordStockIn(admin, OWNER_ID, { itemId: item.id, qty: 10, unitCost: 100, batchDate: "2026-03-10" });
    const { movementId } = await recordStockOut(admin, OWNER_ID, { itemId: item.id, qty: 5, movementDate: "2026-03-11" });
    await voidMovement(admin, OWNER_ID, movementId);

    const result = await getTopMoversByDateRange(admin, "2026-03-01", "2026-03-31");
    expect(result.find((m) => m.itemId === item.id)).toBeUndefined();
  });

  test("limit caps the number of items returned to the highest-ranked ones", async () => {
    const itemA = await makeMoverItem("Limit-A");
    const itemB = await makeMoverItem("Limit-B");
    const itemC = await makeMoverItem("Limit-C");
    for (const [item, qty] of [[itemA, 1], [itemB, 2], [itemC, 3]] as const) {
      await recordStockIn(admin, OWNER_ID, { itemId: item.id, qty: 10, unitCost: 10, batchDate: "2026-04-12" });
      await recordStockOut(admin, OWNER_ID, { itemId: item.id, qty, movementDate: "2026-04-13" });
    }

    const result = await getTopMoversByDateRange(admin, "2026-04-01", "2026-04-30", 2);
    expect(result).toHaveLength(2);
    expect(result.map((m) => m.itemId)).toEqual([itemC.id, itemB.id]);
  });

  test("ties on stock-out value break deterministically by name", async () => {
    const itemZ = await makeMoverItem("Z-Tie");
    const itemY = await makeMoverItem("Y-Tie");
    for (const item of [itemZ, itemY]) {
      await recordStockIn(admin, OWNER_ID, { itemId: item.id, qty: 10, unitCost: 10, batchDate: "2026-05-14" });
      await recordStockOut(admin, OWNER_ID, { itemId: item.id, qty: 1, movementDate: "2026-05-15" });
    }

    const result = await getTopMoversByDateRange(admin, "2026-05-01", "2026-05-31");
    const tied = result.filter((m) => m.itemId === itemZ.id || m.itemId === itemY.id);
    expect(tied.map((m) => m.name)).toEqual(["Top Mover Y-Tie", "Top Mover Z-Tie"]);
  });

  test("an empty range returns an empty array, not an error", async () => {
    const result = await getTopMoversByDateRange(admin, "2099-01-01", "2099-01-31");
    expect(result).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the new tests to verify they fail**

Run: `npx vitest run tests/lib/reports.test.ts -t "getTopMoversByDateRange"`
Expected: FAIL with "getTopMoversByDateRange is not a function" (or a TypeScript error, if `npx vitest run` type-checks on import)

- [ ] **Step 3: Implement `TopMover` and `getTopMoversByDateRange` in `lib/reports.ts`**

Follow `getStockOutValueByDate`'s existing two-step shape exactly: page the OUT `stock_movements` in range (`id, item_id`) via `fetchAllPages`, then page `movement_allocations` for those movement ids via `fetchAllForIds` (both already defined earlier in this file). Sum `qty_allocated * unit_cost_at_allocation` into a `Map<string, number>` keyed by `item_id` (via the movement-id → item-id lookup built from the first query), not by date. Sort entries by value descending, name ascending for ties — resolve `name`/`sku` for the sorted-and-sliced top `limit` entries' item ids only, via a single `.in("id", topIds)` lookup (no chunking needed — `topIds.length <= limit`, always small).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/lib/reports.test.ts -t "getTopMoversByDateRange"`
Expected: PASS (5 tests)

- [ ] **Step 5: Run the full reports test file to confirm no regression**

Run: `npx vitest run tests/lib/reports.test.ts`
Expected: PASS (all tests, including the pre-existing ones)

- [ ] **Step 6: Commit**

```bash
git add lib/reports.ts tests/lib/reports.test.ts
git commit -m "feat: add getTopMoversByDateRange report aggregation"
```

---

### Task 2: `ReportTrendChart` component

**Files:**
- Create: `app/(dashboard)/reports/chart-colors.ts`
- Create: `app/(dashboard)/reports/report-trend-chart.tsx`
- Test: `tests/components/report-trend-chart.test.tsx`

**Interfaces:**
- Consumes: nothing from Task 1 (takes plain data, not `TopMover`/report types directly — see below).
- Produces:
  ```ts
  // chart-colors.ts
  export const CHART_GREEN = "#1e8f52"; // Purchases
  export const CHART_GOLD = "#c9960f";  // Stock-out value / Top Movers

  // report-trend-chart.tsx
  export interface TrendChartPoint {
    label: string;
    purchases: number;
    stockOutValue: number;
  }
  export function ReportTrendChart({ data }: { data: TrendChartPoint[] }): JSX.Element
  ```
  `TrendChartPoint` is deliberately a plain shape (not `ReportTableRow`) so this component has no dependency on the table's module — `page.tsx` (Task 4) passes its existing `tableRows` array straight in, which satisfies this type structurally since `ReportTableRow` already has `label`/`purchases`/`stockOutValue`.

- [ ] **Step 1: Write the failing tests**

```tsx
import { render, screen, fireEvent } from "@testing-library/react";
import { ReportTrendChart, type TrendChartPoint } from "@/app/(dashboard)/reports/report-trend-chart";

const data: TrendChartPoint[] = [
  { label: "1", purchases: 1000, stockOutValue: 400 },
  { label: "2", purchases: 0, stockOutValue: 1234.5 },
];

test("renders a legend naming both series", () => {
  render(<ReportTrendChart data={data} />);
  expect(screen.getByText("Purchases")).toBeInTheDocument();
  expect(screen.getByText("Stock-out value")).toBeInTheDocument();
});

test("is hidden from print", () => {
  render(<ReportTrendChart data={data} />);
  expect(screen.getByTestId("report-trend-chart")).toHaveClass("print:hidden");
});

test("renders without error when every value is zero", () => {
  const zeroed = data.map((d) => ({ ...d, purchases: 0, stockOutValue: 0 }));
  expect(() => render(<ReportTrendChart data={zeroed} />)).not.toThrow();
});

test("clicking a data point reveals both series' exact values, formatted with no currency symbol", () => {
  render(<ReportTrendChart data={data} />);
  fireEvent.click(screen.getByTestId("trend-point-1"));
  expect(screen.getByText("1,234.50")).toBeInTheDocument();
  expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/components/report-trend-chart.test.tsx`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `chart-colors.ts` and `ReportTrendChart` in `report-trend-chart.tsx`**

`"use client"`. Root element carries `data-testid="report-trend-chart"` and `print:hidden`. An `<svg>` with a `viewBox`, `className="w-full h-auto"`, and `aria-label="Purchases and stock-out value trend"`. Two `<path>`/`<polyline>` marks — Purchases solid in `CHART_GREEN`, Stock-out value dashed (`strokeDasharray`) in `CHART_GOLD` — never distinguished by color alone, per the line-chart accessibility rule. A legend row showing both series names with their stroke styles. One invisible, larger-than-the-mark hit target per data point (`data-testid={`trend-point-${index}`}`, `onClick` and `onMouseEnter`/`onFocus` both set the same "active index" state) revealing a tooltip with `data.label` and both values via `formatCurrency` (no symbol — see Global Constraints). Guard the y-axis scale: when every value in `data` is 0, use a fixed non-zero denominator (e.g. treat the max as 1) instead of dividing by the real max, so coordinates never become `NaN`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/components/report-trend-chart.test.tsx`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add "app/(dashboard)/reports/chart-colors.ts" "app/(dashboard)/reports/report-trend-chart.tsx" tests/components/report-trend-chart.test.tsx
git commit -m "feat: add ReportTrendChart component"
```

---

### Task 3: `TopMoversChart` component

**Files:**
- Create: `app/(dashboard)/reports/top-movers-chart.tsx`
- Test: `tests/components/top-movers-chart.test.tsx`

**Interfaces:**
- Consumes: `TopMover` from `lib/reports.ts` (Task 1); `CHART_GOLD` from `./chart-colors` (Task 2).
- Produces:
  ```ts
  export function TopMoversChart({ movers }: { movers: TopMover[] }): JSX.Element
  ```

- [ ] **Step 1: Write the failing tests**

```tsx
import { render, screen, fireEvent } from "@testing-library/react";
import { TopMoversChart } from "@/app/(dashboard)/reports/top-movers-chart";
import type { TopMover } from "@/lib/reports";

const movers: TopMover[] = [
  { itemId: "a1", sku: "SKU-A", name: "Battery A", stockOutValue: 5000 },
  { itemId: "b2", sku: "SKU-B", name: "Battery B", stockOutValue: 2500.5 },
];

test("renders one bar per mover, in the given order", () => {
  render(<TopMoversChart movers={movers} />);
  expect(screen.getByText("Battery A")).toBeInTheDocument();
  expect(screen.getByText("Battery B")).toBeInTheDocument();
});

test("shows an empty state when there are no sales", () => {
  render(<TopMoversChart movers={[]} />);
  expect(screen.getByText("No sales in this period.")).toBeInTheDocument();
});

test("is hidden from print", () => {
  render(<TopMoversChart movers={movers} />);
  expect(screen.getByTestId("top-movers-chart")).toHaveClass("print:hidden");
});

test("renders without error when the only mover has a zero value", () => {
  const zeroMover: TopMover[] = [{ itemId: "z", sku: "SKU-Z", name: "Zero Item", stockOutValue: 0 }];
  expect(() => render(<TopMoversChart movers={zeroMover} />)).not.toThrow();
});

test("clicking a bar reveals its exact value, formatted with no currency symbol", () => {
  render(<TopMoversChart movers={movers} />);
  fireEvent.click(screen.getByTestId("top-mover-bar-b2"));
  expect(screen.getByText("2,500.50")).toBeInTheDocument();
  expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/components/top-movers-chart.test.tsx`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `TopMoversChart` in `top-movers-chart.tsx`**

`"use client"`. Root carries `data-testid="top-movers-chart"` and `print:hidden`. Empty state: `movers.length === 0` renders `<p className="text-sm text-muted-foreground">No sales in this period.</p>` — same convention as `item-activity-list.tsx`'s `"No activity this day."`. Otherwise, one horizontal bar per mover in the order given (already sorted by `getTopMoversByDateRange`; this component does not re-sort), solid `CHART_GOLD` fill, direct value label via `formatCurrency` next to each bar, item `name` as the bar's own label. Each bar's hit target carries `data-testid={`top-mover-bar-${mover.itemId}`}`, with `onClick`/`onMouseEnter`/`onFocus` revealing a tooltip with the exact value. Guard bar-width scaling: when the largest value is 0, render all bars at a minimal non-zero width instead of dividing by 0.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/components/top-movers-chart.test.tsx`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add "app/(dashboard)/reports/top-movers-chart.tsx" tests/components/top-movers-chart.test.tsx
git commit -m "feat: add TopMoversChart component"
```

---

### Task 4: Wire both charts into the Reports page

**Files:**
- Modify: `app/(dashboard)/reports/page.tsx`

**Interfaces:**
- Consumes: `getTopMoversByDateRange`, `TopMover` (Task 1, from `@/lib/reports`); `ReportTrendChart`, `TrendChartPoint` (Task 2); `TopMoversChart` (Task 3); `firstDayOfMonth`, `lastDayOfMonth` (already exported by `@/lib/calendar`, used internally by `getMonthlyReport` — not currently imported by `page.tsx` itself).
- Produces: nothing new — this is the leaf wiring task.

- [ ] **Step 1: Extend the `lib/reports` import** (currently `page.tsx:8-15`) to add `getTopMoversByDateRange` and `type TopMover`; add a new import `import { firstDayOfMonth, lastDayOfMonth } from "@/lib/calendar";`; add `import { ReportTrendChart, type TrendChartPoint } from "./report-trend-chart";` and `import { TopMoversChart } from "./top-movers-chart";`.

- [ ] **Step 2: Add two `let` declarations** alongside the existing ones (`page.tsx:154-163`): `let trendData: TrendChartPoint[] = [];` and `let topMovers: TopMover[] = [];`.

- [ ] **Step 3: In the `view === "month"` branch** (`page.tsx:179-214`), change the `Promise.all([getMonthlyReport(...), shouldFetchDayActivity ? ... : Promise.resolve(null)])` to a three-element `Promise.all` that also runs `getTopMoversByDateRange(adminSupabase, firstDayOfMonth(year, month), lastDayOfMonth(year, month))`, destructuring its result as `movers`. After `tableRows = report.days.map(...)` is assigned, add `trendData = tableRows;` and `topMovers = movers;`.

- [ ] **Step 4: In the `else` (year) branch** (`page.tsx:215-230`), change `const report = await getAnnualReport(supabase, adminSupabase, year);` to `const [report, movers] = await Promise.all([getAnnualReport(supabase, adminSupabase, year), getTopMoversByDateRange(adminSupabase, \`${year}-01-01\`, \`${year}-12-31\`)]);` (the same two date strings `getAnnualReport` already builds internally). After `tableRows = report.months.map(...)` is assigned, add `trendData = tableRows;` and `topMovers = movers;`.

- [ ] **Step 5: In the render**, inside the existing `{view !== "day" && (<div className="bg-card px-4 pb-2"> ... </div>)}` block (`page.tsx:408-415`), add `<ReportTrendChart data={trendData} />` and `<TopMoversChart movers={topMovers} />` immediately before the existing `<ReportTable ... />`, inside the same wrapper div.

- [ ] **Step 6: Run the typechecker**

Run: `npm run typecheck`
Expected: no errors

- [ ] **Step 7: Run the full test suite**

Run: `npm test`
Expected: PASS (no regressions)

- [ ] **Step 8: Manually verify in the browser**

Start the dev server (`npm run dev`), sign in as an owner (or an assistant with cost visibility on), and open `/reports?view=month` and `/reports?view=year`. Confirm: both charts render above the existing table with real data; clicking a trend-chart point and a top-movers bar reveals a tooltip; `/reports?view=day` shows neither chart; opening the browser's print preview (Ctrl/Cmd+P) on the Month or Year view hides both charts while the stat tiles and table remain. Also confirm a period with no activity (e.g. a far-future month) renders the trend chart as a flat zero line and the top-movers chart's empty state, without a console error.

- [ ] **Step 9: Commit**

```bash
git add "app/(dashboard)/reports/page.tsx"
git commit -m "feat: render trend and top-movers charts on the Reports page"
```
