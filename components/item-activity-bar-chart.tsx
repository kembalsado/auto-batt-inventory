import { CHART_GREEN, CHART_GOLD } from "@/lib/chart-colors";

/** Cap on how many items render, so a busy month doesn't overflow a
 * narrow chat bubble — the 8 most active items (by qtyIn + qtyOut), not
 * necessarily all items the caller's own tool result returned. */
const MAX_ITEMS = 8;

export interface ItemActivityBarItem {
  itemId: string;
  name: string;
  qtyIn: number;
  qtyOut: number;
}

/**
 * Compact per-item activity chart for the inventory assistant's chat —
 * quantity only (no cost; `getItemActivityForPeriod`'s `costIn`/`costOut`
 * are only sometimes present, and a conditional chart variant isn't
 * worth the complexity here — cost stays in the model's text answer).
 *
 * Each item is one row: a stacked bar (green = qtyIn, gold = qtyOut,
 * same color meaning as lib/chart-colors.ts everywhere else) whose total
 * width ranks the item against the others by combined qtyIn + qtyOut,
 * plus the exact numbers as text next to it.
 *
 * Renders nothing (`null`) for an empty list — the caller (the chat
 * message renderer) only attaches this chart when there's something to
 * show; this is a defensive second guard, not the primary gate.
 */
export function ItemActivityBarChart({ items }: { items: ItemActivityBarItem[] }) {
  if (items.length === 0) {
    return null;
  }

  const ranked = [...items]
    .sort((a, b) => b.qtyIn + b.qtyOut - (a.qtyIn + a.qtyOut))
    .slice(0, MAX_ITEMS);

  // Guards bar-width scaling: when every item's activity is 0, dividing
  // by the real max would divide by zero — floor it at 1 so every bar
  // still renders at a minimal, non-NaN width instead.
  const maxTotal = Math.max(1, ...ranked.map((item) => item.qtyIn + item.qtyOut));

  return (
    <div data-testid="item-activity-bar-chart" className="flex flex-col gap-1.5">
      {ranked.map((item) => {
        const total = item.qtyIn + item.qtyOut;
        const widthPct = Math.max(2, (total / maxTotal) * 100);
        const inShare = total > 0 ? (item.qtyIn / total) * 100 : 50;

        return (
          <div key={item.itemId} className="flex flex-col gap-0.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span data-testid="item-activity-name" className="truncate font-medium">
                {item.name}
              </span>
              <span className="shrink-0 text-muted-foreground">
                In: {item.qtyIn} &middot; Out: {item.qtyOut}
              </span>
            </div>
            <span className="flex h-2 rounded-sm bg-muted" style={{ width: `${widthPct}%` }}>
              <span
                className="block h-full rounded-l-sm"
                style={{ width: `${inShare}%`, backgroundColor: CHART_GREEN }}
              />
              <span
                className="block h-full rounded-r-sm"
                style={{ width: `${100 - inShare}%`, backgroundColor: CHART_GOLD }}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}
