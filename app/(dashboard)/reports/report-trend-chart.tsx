"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/format";
import { CHART_GREEN, CHART_GOLD } from "@/lib/chart-colors";

export interface TrendChartPoint {
  label: string;
  purchases: number;
  stockOutValue: number;
}

const WIDTH = 600;
const HEIGHT = 220;
const PADDING_LEFT = 52;
const PADDING_RIGHT = 8;
const PADDING_TOP = 10;
const PADDING_BOTTOM = 20;
const PLOT_WIDTH = WIDTH - PADDING_LEFT - PADDING_RIGHT;
const PLOT_HEIGHT = HEIGHT - PADDING_TOP - PADDING_BOTTOM;

/** Fractions of the plot height a y-axis gridline sits at, 0 (baseline) to
 * 1 (the series max) — evenly spaced regardless of the actual data, so
 * placement never depends on the divide-by-zero guard below. */
const GRIDLINE_FRACTIONS = [0, 1 / 3, 2 / 3, 1];

/** Whether to show `data[index]`'s own x-axis label: a 12-point (month-by-
 * month, Year view) series shows every label; a longer day-by-day (Month
 * view) series is thinned to every 5th day plus the last, per the design
 * spec's "What's left to the builder" note. */
function shouldShowXLabel(index: number, length: number): boolean {
  return length <= 12 || index % 5 === 0 || index === length - 1;
}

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
 * color alone, per the line-chart accessibility rule. `displayMax` (the
 * real data max, 0 when every value is 0) drives gridline labels; `scaleMax`
 * (floored at 1) drives point/gridline geometry — dividing by the real max
 * would divide by zero when every value is 0, but gridline *position* is
 * computed from the fraction alone, independent of `displayMax`, so the
 * floor never distorts where a gridline actually sits.
 *
 * Each data point's hit target is a full-plot-height band, not a small
 * marker at the line — large enough to tap on a phone, and it covers both
 * series regardless of which one is higher that day, not just whichever
 * line happens to be on top. Each band carries its own `aria-label` (no
 * `role="img"` on the `<svg>` itself — that would collapse these
 * interactive bands out of the accessibility tree).
 */
export function ReportTrendChart({ data }: { data: TrendChartPoint[] }) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const displayMax = Math.max(0, ...data.flatMap((d) => [d.purchases, d.stockOutValue]));
  const scaleMax = Math.max(1, displayMax);
  const xStep = data.length > 1 ? PLOT_WIDTH / (data.length - 1) : 0;
  const bandWidth = data.length > 1 ? xStep : PLOT_WIDTH;

  function xFor(index: number): number {
    return PADDING_LEFT + index * xStep;
  }
  function yFor(value: number): number {
    return PADDING_TOP + PLOT_HEIGHT - (value / scaleMax) * PLOT_HEIGHT;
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
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-auto w-full">
        {GRIDLINE_FRACTIONS.map((f) => {
          const y = PADDING_TOP + PLOT_HEIGHT - f * PLOT_HEIGHT;
          return (
            <g key={f}>
              <line
                x1={PADDING_LEFT}
                x2={WIDTH - PADDING_RIGHT}
                y1={y}
                y2={y}
                stroke="currentColor"
                className="text-border"
                strokeWidth={1}
              />
              <text
                x={PADDING_LEFT - 6}
                y={y}
                textAnchor="end"
                dominantBaseline="middle"
                className="fill-muted-foreground text-[9px]"
              >
                {formatCurrency(displayMax * f)}
              </text>
            </g>
          );
        })}
        {data.map(
          (d, i) =>
            shouldShowXLabel(i, data.length) && (
              <text
                key={i}
                x={xFor(i)}
                y={HEIGHT - 4}
                textAnchor="middle"
                className="fill-muted-foreground text-[9px]"
              >
                {d.label}
              </text>
            )
        )}
        <polyline points={purchasesPoints} fill="none" stroke={CHART_GREEN} strokeWidth={2} />
        <polyline
          points={stockOutPoints}
          fill="none"
          stroke={CHART_GOLD}
          strokeWidth={2}
          strokeDasharray="6 4"
        />
        {data.map((d, i) => (
          <rect
            key={i}
            data-testid={`trend-point-${i}`}
            role="button"
            tabIndex={0}
            aria-label={`${d.label}: Purchases ${formatCurrency(d.purchases)}, Stock-out value ${formatCurrency(d.stockOutValue)}`}
            x={xFor(i) - bandWidth / 2}
            y={PADDING_TOP}
            width={bandWidth}
            height={PLOT_HEIGHT}
            fill="transparent"
            onClick={() => setActiveIndex(i)}
            onMouseEnter={() => setActiveIndex(i)}
            onFocus={() => setActiveIndex(i)}
            style={{ cursor: "pointer" }}
          />
        ))}
      </svg>
      {active && (
        <div
          data-testid="trend-tooltip"
          aria-live="polite"
          className="mt-1 text-xs text-brand-ink"
        >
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
