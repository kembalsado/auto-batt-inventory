import { CHART_GREEN, CHART_GOLD } from "@/lib/chart-colors";

export interface TwoValueBarChartProps {
  labelA: string;
  valueA: number;
  labelB: string;
  valueB: number;
  /** How to render each value — e.g. `formatCurrency` for ₱ totals, or a
   * plain `(n) => n.toLocaleString()` for unit quantities. Required
   * rather than defaulted, so a caller can't accidentally reuse a
   * currency formatter for a quantity or vice versa. */
  formatValue: (value: number) => string;
}

/**
 * A compact two-category comparison bar, for the inventory assistant's
 * chat — narrower than the Reports page's own charts (report-trend-chart.tsx,
 * top-movers-chart.tsx), which assume a much wider content area.
 *
 * `labelA`/`valueA` is always the "in" direction (green), `labelB`/`valueB`
 * always "out" (gold) — same color meaning `lib/chart-colors.ts` documents
 * everywhere else it's used (Purchases/stock-in green, Stock-out
 * value/stock-out gold).
 */
export function TwoValueBarChart({
  labelA,
  valueA,
  labelB,
  valueB,
  formatValue,
}: TwoValueBarChartProps) {
  // Guards bar-width scaling: when both values are 0, dividing by the
  // real max would divide by zero — floor it at 1 so both bars still
  // render at a minimal, non-NaN width instead.
  const maxValue = Math.max(1, valueA, valueB);

  const rows = [
    { label: labelA, value: valueA, color: CHART_GREEN },
    { label: labelB, value: valueB, color: CHART_GOLD },
  ];

  return (
    <div data-testid="two-value-bar-chart" className="flex flex-col gap-1">
      {rows.map((row) => {
        const widthPct = Math.max(2, (row.value / maxValue) * 100);
        return (
          <div key={row.label} className="flex items-center gap-2 text-xs">
            <span className="w-20 shrink-0 truncate">{row.label}</span>
            <span className="h-3 flex-1 rounded-sm bg-muted">
              <span
                className="block h-full rounded-sm"
                style={{ width: `${widthPct}%`, backgroundColor: row.color }}
              />
            </span>
            <span className="w-16 shrink-0 text-right font-medium">
              {formatValue(row.value)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
