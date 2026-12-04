import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { createCategory } from "@/lib/categories";
import { createItem } from "@/lib/items";
import { recordStockIn } from "@/lib/movements";
import { createCarMake } from "@/lib/car-makes";
import { replaceFitmentsForItem } from "@/lib/item-fitments";
import { getSettings } from "@/lib/settings";
import { getLowStockItems, getItemStock } from "@/lib/assistant-queries";

// Plain anon-key client used to sign in as a real user, same helper shape
// tests/lib/reports.test.ts uses — a unique storageKey per test file keeps
// its session out of any other file's GoTrueClient instance.
function createAnonClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        storageKey: `test-${randomUUID()}`,
      },
    }
  );
}

const PASSWORD = "test-password-123";

describe("getLowStockItems / getItemStock", () => {
  const admin = createAdminClient();
  let ownerClient: ReturnType<typeof createAnonClient>;

  const createdItemIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdMakeIds: string[] = [];
  let OWNER_ID: string;

  let lowThresholdItemId: string;
  let aboveThresholdItemId: string;
  let nullThresholdItemId: string;
  let seededItemId: string;
  let seededSku: string;
  let seededName: string;
  let fittedItemId: string;

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    const ownerEmail = `test-assistant-owner-${runId}@example.com`;

    const { data: user } = await admin.auth.admin.createUser({
      email: ownerEmail,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    OWNER_ID = user!.user!.id;

    ownerClient = createAnonClient();
    const { error: signInError } = await ownerClient.auth.signInWithPassword({
      email: ownerEmail,
      password: PASSWORD,
    });
    if (signInError) {
      throw signInError;
    }

    const category = await createCategory(admin, OWNER_ID, `Assistant-${runId}`);
    createdCategoryIds.push(category.id);

    const settings = await getSettings(admin);
    const belowDefaultQty = Math.max(0, settings.defaultLowStockThreshold - 1);

    const lowThresholdItem = await createItem(admin, OWNER_ID, {
      name: `Low Threshold Item ${runId}`,
      categoryId: category.id,
      unit: "pcs",
      lowStockThreshold: 5,
    });
    lowThresholdItemId = lowThresholdItem.id;
    createdItemIds.push(lowThresholdItemId);
    await recordStockIn(admin, OWNER_ID, {
      itemId: lowThresholdItemId,
      qty: 3,
      unitCost: 100,
      batchDate: "2026-11-01",
    });

    const nullThresholdItem = await createItem(admin, OWNER_ID, {
      name: `Null Threshold Item ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    nullThresholdItemId = nullThresholdItem.id;
    createdItemIds.push(nullThresholdItemId);
    await recordStockIn(admin, OWNER_ID, {
      itemId: nullThresholdItemId,
      qty: belowDefaultQty,
      unitCost: 100,
      batchDate: "2026-11-01",
    });

    const aboveThresholdItem = await createItem(admin, OWNER_ID, {
      name: `Above Threshold Item ${runId}`,
      categoryId: category.id,
      unit: "pcs",
      lowStockThreshold: 5,
    });
    aboveThresholdItemId = aboveThresholdItem.id;
    createdItemIds.push(aboveThresholdItemId);
    await recordStockIn(admin, OWNER_ID, {
      itemId: aboveThresholdItemId,
      qty: 50,
      unitCost: 100,
      batchDate: "2026-11-01",
    });

    const seededItem = await createItem(admin, OWNER_ID, {
      name: `Searchable Widget ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    seededItemId = seededItem.id;
    seededSku = seededItem.sku;
    seededName = seededItem.name;
    createdItemIds.push(seededItemId);
    await recordStockIn(admin, OWNER_ID, {
      itemId: seededItemId,
      qty: 20,
      unitCost: 100,
      batchDate: "2026-11-01",
    });

    const make = await createCarMake(admin, OWNER_ID, `Toyota-${runId}`);
    createdMakeIds.push(make.id);

    const fittedItem = await createItem(admin, OWNER_ID, {
      name: `Battery For Fitted Car ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    fittedItemId = fittedItem.id;
    createdItemIds.push(fittedItemId);
    await recordStockIn(admin, OWNER_ID, {
      itemId: fittedItemId,
      qty: 10,
      unitCost: 100,
      batchDate: "2026-11-01",
    });
    await replaceFitmentsForItem(admin, fittedItemId, [
      {
        makeId: make.id,
        model: "Vios",
        variant: null,
        yearFrom: 2010,
        yearTo: 2015,
        yearToPresent: false,
      },
    ]);
  });

  afterAll(async () => {
    const { data: batchRows } = await admin
      .from("batches")
      .select("id")
      .in("item_id", createdItemIds);
    const batchIds = (batchRows ?? []).map((b) => b.id);

    const steps: [string, () => PromiseLike<{ error: unknown }>][] = [
      ["movement_allocations", () =>
        batchIds.length > 0
          ? admin.from("movement_allocations").delete().in("batch_id", batchIds)
          : Promise.resolve({ error: null })],
      ["stock_movements", () =>
        admin.from("stock_movements").delete().in("item_id", createdItemIds)],
      ["batches", () => admin.from("batches").delete().in("item_id", createdItemIds)],
      ["item_fitments", () => admin.from("item_fitments").delete().in("item_id", createdItemIds)],
      ["audit_log", () => admin.from("audit_log").delete().eq("actor_id", OWNER_ID)],
      ["items", () => admin.from("items").delete().in("id", createdItemIds)],
      ["car_makes", () => admin.from("car_makes").delete().in("id", createdMakeIds)],
      ["categories", () => admin.from("categories").delete().in("id", createdCategoryIds)],
      ["profiles", () => admin.from("profiles").delete().eq("id", OWNER_ID)],
    ];
    for (const [table, run] of steps) {
      const { error } = await run();
      if (error) {
        throw new Error(`assistant-queries.test.ts cleanup failed deleting ${table}: ${JSON.stringify(error)}`);
      }
    }
    await admin.auth.admin.deleteUser(OWNER_ID);
  });

  describe("getLowStockItems", () => {
    test("returns only items at or below their own low-stock threshold", async () => {
      const result = await getLowStockItems(ownerClient);
      expect(result.map((r) => r.itemId)).toContain(lowThresholdItemId);
      expect(result.map((r) => r.itemId)).not.toContain(aboveThresholdItemId);
    });

    test("falls back to the global default threshold when the item has none set", async () => {
      const result = await getLowStockItems(ownerClient);
      expect(result.map((r) => r.itemId)).toContain(nullThresholdItemId);
    });
  });

  describe("getItemStock", () => {
    test("matches by SKU, case-insensitively", async () => {
      const result = await getItemStock(ownerClient, seededSku.toLowerCase());
      expect(result.map((r) => r.itemId)).toContain(seededItemId);
    });

    test("matches by name substring", async () => {
      const result = await getItemStock(ownerClient, seededName.slice(0, 10));
      expect(result.map((r) => r.itemId)).toContain(seededItemId);
    });

    test("matches by fitment/vehicle text", async () => {
      const result = await getItemStock(ownerClient, "Vios");
      expect(result.map((r) => r.itemId)).toContain(fittedItemId);
    });

    test("returns an empty array when nothing matches", async () => {
      const result = await getItemStock(ownerClient, "no-such-item-xyz-zzz");
      expect(result).toEqual([]);
    });
  });
});
