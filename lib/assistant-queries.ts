import type { SupabaseClient } from "@supabase/supabase-js";
import { buildStockListRows } from "@/lib/stock-list";
import { listFitmentsForItems } from "@/lib/item-fitments";
import { canSeeCost, type Role, type CostSettingsLike } from "@/lib/permissions";
import { getDailyReport, getMonthlyReport, getAnnualReport } from "@/lib/reports";

/**
 * One item as the inventory assistant's tools report it — always built
 * by passing `"assistant"` to `buildStockListRows` regardless of the
 * real caller's role, so these tools structurally cannot surface cost
 * fields even if `StockListRow` grows one later.
 */
export interface AssistantStockItem {
  itemId: string;
  sku: string;
  name: string;
  qtyOnHand: number;
  unit: string;
  vehicle: string;
}

function toAssistantStockItem(row: {
  id: string;
  sku: string;
  name: string;
  qtyOnHand: number;
  unit: string;
  vehicle: string;
}): AssistantStockItem {
  return {
    itemId: row.id,
    sku: row.sku,
    name: row.name,
    qtyOnHand: row.qtyOnHand,
    unit: row.unit,
    vehicle: row.vehicle,
  };
}

/** Every active item currently at or below its low-stock threshold. */
export async function getLowStockItems(
  supabase: SupabaseClient
): Promise<AssistantStockItem[]> {
  const rows = await buildStockListRows(supabase, "assistant");
  return rows.filter((row) => row.isLowStock).map(toAssistantStockItem);
}

/**
 * Every active item whose SKU, name, or fitment/vehicle text contains
 * `query` (case-insensitive substring match).
 */
export async function getItemStock(
  supabase: SupabaseClient,
  query: string
): Promise<AssistantStockItem[]> {
  const needle = query.toLowerCase();
  const rows = await buildStockListRows(supabase, "assistant");
  return rows
    .filter(
      (row) =>
        row.sku.toLowerCase().includes(needle) ||
        row.name.toLowerCase().includes(needle) ||
        row.vehicleSearchText.toLowerCase().includes(needle)
    )
    .map(toAssistantStockItem);
}

/** One in-stock or out-of-stock item matched by `findCompatibleInStock`. */
export interface CompatibleItem {
  itemId: string;
  sku: string;
  name: string;
  qtyOnHand: number;
  unit: string;
}

/**
 * The result of a car-fitment compatibility search. `ambiguous` only
 * ever occurs when `make` was not given and the matching fitments span
 * more than one distinct make — the caller (the chat agent) is expected
 * to ask which make before trying again.
 */
export type FindCompatibleResult =
  | { status: "in_stock"; inStock: CompatibleItem[]; outOfStock: CompatibleItem[] }
  | { status: "out_of_stock_only"; outOfStock: CompatibleItem[] }
  | { status: "no_fitment_data" }
  | { status: "ambiguous"; candidateMakes: string[] };

/**
 * Finds items whose `item_fitments` rows match a customer's described
 * car (model required; make and year optional/best-effort). See the
 * matching rule in docs/superpowers/plans/2026-12-04-inventory-assistant.md
 * Task 2.
 */
export async function findCompatibleInStock(
  supabase: SupabaseClient,
  params: { model: string; make?: string; year?: number }
): Promise<FindCompatibleResult> {
  const stockRows = await buildStockListRows(supabase, "assistant");
  const itemIds = stockRows.map((row) => row.id);
  const fitmentsByItemId = await listFitmentsForItems(supabase, itemIds);

  const modelNeedle = params.model.toLowerCase();
  const makeNeedle = params.make?.toLowerCase();

  const matchingItemIds = new Set<string>();
  const matchingMakeNames = new Set<string>();

  for (const [itemId, fitments] of fitmentsByItemId) {
    for (const fitment of fitments) {
      if (!fitment.model?.toLowerCase().includes(modelNeedle)) {
        continue;
      }
      if (makeNeedle && fitment.makeName?.toLowerCase() !== makeNeedle) {
        continue;
      }
      if (params.year != null && fitment.yearFrom != null) {
        const yearOk =
          params.year >= fitment.yearFrom &&
          (fitment.yearToPresent || fitment.yearTo == null || params.year <= fitment.yearTo);
        if (!yearOk) {
          continue;
        }
      }
      matchingItemIds.add(itemId);
      if (fitment.makeName) {
        matchingMakeNames.add(fitment.makeName);
      }
    }
  }

  if (matchingItemIds.size === 0) {
    return { status: "no_fitment_data" };
  }

  if (!makeNeedle && matchingMakeNames.size > 1) {
    return { status: "ambiguous", candidateMakes: Array.from(matchingMakeNames) };
  }

  const stockRowById = new Map(stockRows.map((row) => [row.id, row]));
  const inStock: CompatibleItem[] = [];
  const outOfStock: CompatibleItem[] = [];
  for (const itemId of matchingItemIds) {
    const row = stockRowById.get(itemId);
    if (!row) {
      continue;
    }
    const item: CompatibleItem = {
      itemId: row.id,
      sku: row.sku,
      name: row.name,
      qtyOnHand: row.qtyOnHand,
      unit: row.unit,
    };
    if (row.qtyOnHand > 0) {
      inStock.push(item);
    } else {
      outOfStock.push(item);
    }
  }

  if (inStock.length > 0) {
    return { status: "in_stock", inStock, outOfStock };
  }
  return { status: "out_of_stock_only", outOfStock };
}

/** The result of `getReportTotals` — `totals` is only present when `permitted` is true. */
export interface AssistantReportResult {
  permitted: boolean;
  totals?: { purchases: number; stockOutValue: number };
}

/**
 * Purchases + stock-out-value totals for a day, month, or year, gated by
 * `canSeeCost` exactly as the Reports page gates them: a caller who
 * can't see cost gets `{ permitted: false }`, never a number or a zero.
 */
export async function getReportTotals(
  supabase: SupabaseClient,
  adminSupabase: SupabaseClient,
  role: Role,
  settings: CostSettingsLike,
  params:
    | { period: "day"; date: string }
    | { period: "month"; year: number; month: number }
    | { period: "year"; year: number }
): Promise<AssistantReportResult> {
  if (!canSeeCost(role, settings)) {
    return { permitted: false };
  }

  if (params.period === "day") {
    const report = await getDailyReport(supabase, adminSupabase, params.date);
    return {
      permitted: true,
      totals: { purchases: report.purchases, stockOutValue: report.stockOutValue },
    };
  }

  if (params.period === "month") {
    const report = await getMonthlyReport(supabase, adminSupabase, params.year, params.month);
    return {
      permitted: true,
      totals: { purchases: report.purchases, stockOutValue: report.stockOutValue },
    };
  }

  const report = await getAnnualReport(supabase, adminSupabase, params.year);
  return {
    permitted: true,
    totals: { purchases: report.purchases, stockOutValue: report.stockOutValue },
  };
}
