"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/format";
import { CHART_GREEN, CHART_GOLD } from "./chart-colors";

export interface TrendChartPoint {
  label: string;
  purchases: number;
  stockOutValue: number;
}

const WIDTH = 600;
const HEIGHT = 200;
const PADDING_LEFT = 8;
const PADDING_RIGHT = 8;
const PADDING_TOP = 10;
const PADDING_BOTTOM = 10;
const PLOT_WIDTH = WIDTH - PADDING_LEFT - PADDING_RIGHT;
const PLOT_HEIGHT = HEIGHT - PADDING_TOP - PADDING_BOTTOM;

/**
 * Purchases-vs-Stock-out-value trend line for the Reports page's Month/Year
 * views. Hand-rolled SVG (no charting library) — see
 * docs/superpowers/specs/2026-12-05-reports-charts-design.md.
 *
 * `data` is a plain shape, not `ReportTableRow`, so this component has no
 * dependency on report-table.tsx — the caller (page.tsx) passes its
 * existing `tableRows` straight in, which satisfies this type structurally,
 * so the chart can never disagree with the table below it.
 *
 * Purchases (solid) and Stock-out value (dashed) are never distinguished by
 * color alone, per the line-chart accessibility rule. The y-axis scale
 * guards against an all-zero period: dividing by the real max would divide
 * by zero, so the max is floored at 1.
 */
export function ReportTrendChart({ data }: { data: TrendChartPoint[] }) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const maxValue = Math.max(1, ...data.flatMap((d) => [d.purchases, d.stockOutValue]));
  const xStep = data.length > 1 ? PLOT_WIDTH / (data.length - 1) : 0;

  function xFor(index: number): number {
    return PADDING_LEFT + index * xStep;
  }
  function yFor(value: number): number {
    return PADDING_TOP + PLOT_HEIGHT - (value / maxValue) * PLOT_HEIGHT;
  }

  const purchasesPoints = data.map((d, i) => `${xFor(i)},${yFor(d.purchases)}`).join(" ");
  const stockOutPoints = data.map((d, i) => `${xFor(i)},${yFor(d.stockOutValue)}`).join(" ");

  const active = activeIndex != null ? data[activeIndex] : null;

  return (
    <div data-testid="report-trend-chart" className="print:hidden mt-2">
      <div className="mb-1 flex items-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span
            className="inline-block h-0.5 w-3"
            style={{ backgroundColor: CHART_GREEN }}
            aria-hidden="true"
          />
          Purchases
        </span>
        <span className="flex items-center gap-1.5">
          <span
            className="inline-block h-0 w-3 border-t-2 border-dashed"
            style={{ borderColor: CHART_GOLD }}
            aria-hidden="true"
          />
          Stock-out value
        </span>
      </div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-auto w-full"
        role="img"
        aria-label="Purchases and stock-out value trend"
      >
        <polyline points={purchasesPoints} fill="none" stroke={CHART_GREEN} strokeWidth={2} />
        <polyline
          points={stockOutPoints}
          fill="none"
          stroke={CHART_GOLD}
          strokeWidth={2}
          strokeDasharray="6 4"
        />
        {data.map((d, i) => (
          <circle
            key={i}
            data-testid={`trend-point-${i}`}
            cx={xFor(i)}
            cy={yFor(Math.max(d.purchases, d.stockOutValue))}
            r={8}
            fill="transparent"
            tabIndex={0}
            onClick={() => setActiveIndex(i)}
            onMouseEnter={() => setActiveIndex(i)}
            onFocus={() => setActiveIndex(i)}
            style={{ cursor: "pointer" }}
          />
        ))}
      </svg>
      {active && (
        <div className="mt-1 text-xs text-brand-ink">
          <span className="font-semibold">{active.label}</span>
          <span className="ml-2 text-muted-foreground">Purchases:</span>{" "}
          <span>{formatCurrency(active.purchases)}</span>
          <span className="ml-2 text-muted-foreground">Stock-out value:</span>{" "}
          <span>{formatCurrency(active.stockOutValue)}</span>
        </div>
      )}
    </div>
  );
}
