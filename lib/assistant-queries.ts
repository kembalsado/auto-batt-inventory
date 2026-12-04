import type { SupabaseClient } from "@supabase/supabase-js";
import { buildStockListRows } from "@/lib/stock-list";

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
