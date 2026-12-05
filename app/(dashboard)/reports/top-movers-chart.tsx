"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/format";
import type { TopMover } from "@/lib/reports";
import { CHART_GOLD } from "@/lib/chart-colors";

/**
 * Ranked bar chart of the top stock-out movers for the Reports page's
 * Month/Year views. Hand-rolled SVG-free (plain HTML bars, length via
 * width %) — see docs/superpowers/specs/2026-12-05-reports-charts-design.md.
 *
 * Renders `movers` in the order given — already sorted descending by
 * `getTopMoversByDateRange` — this component does not re-sort. Gold fill
 * (not green): Top Movers ranks by stock-out value, the same metric the
 * trend chart already colors gold, so the two charts agree on what gold
 * means.
 */
export function TopMoversChart({ movers }: { movers: TopMover[] }) {
  const [activeItemId, setActiveItemId] = useState<string | null>(null);

  const heading = (
    <h3 className="text-xs font-semibold text-muted-foreground">Top movers by stock-out value</h3>
  );

  if (movers.length === 0) {
    return (
      <div data-testid="top-movers-chart" className="print:hidden mt-3">
        {heading}
        <p className="mt-1 text-sm text-muted-foreground">No sales in this period.</p>
      </div>
    );
  }

  // Guards bar-width scaling: when every mover's value is 0, dividing by
  // the real max would divide by zero — floor it at 1 so every bar still
  // renders at a minimal, non-NaN width instead.
  const maxValue = Math.max(1, ...movers.map((m) => m.stockOutValue));

  return (
    <div data-testid="top-movers-chart" className="print:hidden mt-3">
      {heading}
      <div className="mt-1 flex flex-col gap-1.5">
        {movers.map((mover) => {
          const widthPct = Math.max(2, (mover.stockOutValue / maxValue) * 100);
          const isActive = mover.itemId === activeItemId;
          return (
            <div
              key={mover.itemId}
              className={`flex items-center gap-2 text-xs ${isActive ? "font-semibold text-brand-ink" : ""}`}
            >
              <span className="w-24 shrink-0 truncate text-brand-ink">{mover.name}</span>
              <button
                type="button"
                data-testid={`top-mover-bar-${mover.itemId}`}
                aria-label={`${mover.name}: ${formatCurrency(mover.stockOutValue)}`}
                className={`h-4 flex-1 cursor-pointer rounded-sm bg-muted text-left ${isActive ? "ring-2 ring-brand-ink/40" : ""}`}
                onClick={() => setActiveItemId(mover.itemId)}
                onMouseEnter={() => setActiveItemId(mover.itemId)}
                onFocus={() => setActiveItemId(mover.itemId)}
              >
                <span
                  className="block h-full rounded-sm"
                  style={{ width: `${widthPct}%`, backgroundColor: CHART_GOLD }}
                />
              </button>
              <span className="w-20 shrink-0 text-right text-muted-foreground">
                {formatCurrency(mover.stockOutValue)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
