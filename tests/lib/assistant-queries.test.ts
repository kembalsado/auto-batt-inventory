import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { createCategory } from "@/lib/categories";
import { createItem } from "@/lib/items";
import { recordStockIn, recordStockOut } from "@/lib/movements";
import { createCarMake } from "@/lib/car-makes";
import { replaceFitmentsForItem } from "@/lib/item-fitments";
import { getSettings } from "@/lib/settings";
import {
  getLowStockItems,
  getItemStock,
  findCompatibleInStock,
  getReportTotals,
  getStockMovementTotals,
  getItemActivityForPeriod,
} from "@/lib/assistant-queries";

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

// Deviates from the plan's literal test inputs ("Toyota"/"Vios"/"Wigo"/
// "Civic") in one way: car_makes.name is globally unique and this shared
// dev database already has the real PH makes seeded
// (supabase/migrations/0026_seed_ph_car_makes_and_models.sql), so new
// makes can't be created with those names — and other feature work has
// left real fitment data (e.g. an actual Toyota Vios fitment) in this
// same database, so matching on the literal model text "Vios" risks
// picking up unrelated pre-existing items and breaking a status
// assertion (an unrelated in-stock "Vios" item would turn an expected
// out_of_stock_only into in_stock, etc). Ruling: look up the real,
// already-seeded makes by name (Toyota/Honda/Nissan/Mitsubishi) instead
// of creating new ones, and suffix every MODEL string with this run's
// id so it can't collide with any other fitment row in the database.
// The matching rule under test (case-insensitive substring, year-range,
// ambiguity-by-make) is identical either way.
describe("findCompatibleInStock", () => {
  const admin = createAdminClient();
  let ownerClient: ReturnType<typeof createAnonClient>;

  const createdItemIds: string[] = [];
  const createdCategoryIds: string[] = [];
  let OWNER_ID: string;

  let viosInStockItemId: string;
  let wigoOutOfStockItemId: string;
  let viosModel: string;
  let wigoModel: string;
  let terraModel: string;
  let monteroModel: string;
  let civicModel: string;
  let nonexistentMake: string;

  async function makeIdByName(name: string): Promise<string> {
    const { data, error } = await admin
      .from("car_makes")
      .select("id")
      .eq("name", name)
      .single();
    if (error) throw error;
    return data.id;
  }

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    const ownerEmail = `test-fitment-owner-${runId}@example.com`;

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

    const category = await createCategory(admin, OWNER_ID, `Fitment-${runId}`);
    createdCategoryIds.push(category.id);

    const toyotaId = await makeIdByName("Toyota");
    const hondaId = await makeIdByName("Honda");
    const nissanId = await makeIdByName("Nissan");
    const mitsubishiId = await makeIdByName("Mitsubishi");

    viosModel = `Vios-${runId}`;
    wigoModel = `Wigo-${runId}`;
    terraModel = `Terra-${runId}`;
    monteroModel = `Montero-${runId}`;
    civicModel = `Civic-${runId}`;
    nonexistentMake = `No-Such-Make-${runId}`;

    const viosItem = await createItem(admin, OWNER_ID, {
      name: `Vios Battery ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    viosInStockItemId = viosItem.id;
    createdItemIds.push(viosInStockItemId);
    await recordStockIn(admin, OWNER_ID, {
      itemId: viosInStockItemId,
      qty: 5,
      unitCost: 100,
      batchDate: "2026-11-01",
    });
    await replaceFitmentsForItem(admin, viosInStockItemId, [
      { makeId: toyotaId, model: viosModel, variant: null, yearFrom: 2010, yearTo: 2015, yearToPresent: false },
    ]);

    // Deliberately never stocked in — qtyOnHand stays 0, for the
    // out_of_stock_only case.
    const wigoItem = await createItem(admin, OWNER_ID, {
      name: `Wigo Battery ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    wigoOutOfStockItemId = wigoItem.id;
    createdItemIds.push(wigoOutOfStockItemId);
    await replaceFitmentsForItem(admin, wigoOutOfStockItemId, [
      { makeId: toyotaId, model: wigoModel, variant: null, yearFrom: 2018, yearTo: 2020, yearToPresent: false },
    ]);

    const terraItem = await createItem(admin, OWNER_ID, {
      name: `Terra Battery ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    createdItemIds.push(terraItem.id);
    await recordStockIn(admin, OWNER_ID, {
      itemId: terraItem.id,
      qty: 2,
      unitCost: 100,
      batchDate: "2026-11-01",
    });
    await replaceFitmentsForItem(admin, terraItem.id, [
      { makeId: nissanId, model: terraModel, variant: null, yearFrom: 2015, yearTo: null, yearToPresent: true },
    ]);

    const monteroItem = await createItem(admin, OWNER_ID, {
      name: `Montero Battery ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    createdItemIds.push(monteroItem.id);
    await recordStockIn(admin, OWNER_ID, {
      itemId: monteroItem.id,
      qty: 2,
      unitCost: 100,
      batchDate: "2026-11-01",
    });
    await replaceFitmentsForItem(admin, monteroItem.id, [
      { makeId: mitsubishiId, model: monteroModel, variant: null, yearFrom: null, yearTo: null, yearToPresent: false },
    ]);

    const civicHondaItem = await createItem(admin, OWNER_ID, {
      name: `Civic Honda-fit Battery ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    createdItemIds.push(civicHondaItem.id);
    await recordStockIn(admin, OWNER_ID, {
      itemId: civicHondaItem.id,
      qty: 1,
      unitCost: 100,
      batchDate: "2026-11-01",
    });
    await replaceFitmentsForItem(admin, civicHondaItem.id, [
      { makeId: hondaId, model: civicModel, variant: null, yearFrom: 2016, yearTo: 2020, yearToPresent: false },
    ]);

    const civicToyotaItem = await createItem(admin, OWNER_ID, {
      name: `Civic Toyota-fit Battery ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    createdItemIds.push(civicToyotaItem.id);
    await recordStockIn(admin, OWNER_ID, {
      itemId: civicToyotaItem.id,
      qty: 1,
      unitCost: 100,
      batchDate: "2026-11-01",
    });
    await replaceFitmentsForItem(admin, civicToyotaItem.id, [
      { makeId: toyotaId, model: civicModel, variant: null, yearFrom: 2016, yearTo: 2020, yearToPresent: false },
    ]);
  });

  afterAll(async () => {
    const { data: batchRows } = await admin
      .from("batches")
      .select("id")
      .in("item_id", createdItemIds);
    const batchIds = (batchRows ?? []).map((b) => b.id);

    // car_makes is NOT deleted here — Toyota/Honda/Nissan/Mitsubishi are
    // real, pre-existing seeded rows this file only reads.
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
      ["categories", () => admin.from("categories").delete().in("id", createdCategoryIds)],
      ["profiles", () => admin.from("profiles").delete().eq("id", OWNER_ID)],
    ];
    for (const [table, run] of steps) {
      const { error } = await run();
      if (error) {
        throw new Error(`assistant-queries.test.ts (findCompatibleInStock) cleanup failed deleting ${table}: ${JSON.stringify(error)}`);
      }
    }
    await admin.auth.admin.deleteUser(OWNER_ID);
  });

  test("returns in_stock with matches when make+model+year fitment exists and has stock", async () => {
    const result = await findCompatibleInStock(ownerClient, { make: "Toyota", model: viosModel, year: 2012 });
    expect(result.status).toBe("in_stock");
    expect((result as { inStock: { itemId: string }[] }).inStock.map((i) => i.itemId)).toContain(viosInStockItemId);
  });

  test("returns out_of_stock_only when matching items all have zero qty", async () => {
    const result = await findCompatibleInStock(ownerClient, { make: "Toyota", model: wigoModel, year: 2019 });
    expect(result.status).toBe("out_of_stock_only");
    expect((result as { outOfStock: { itemId: string }[] }).outOfStock.map((i) => i.itemId)).toContain(wigoOutOfStockItemId);
  });

  test("returns no_fitment_data when nothing matches the given make/model at all", async () => {
    const result = await findCompatibleInStock(ownerClient, { make: "Honda", model: viosModel });
    expect(result.status).toBe("no_fitment_data");
  });

  test("returns no_fitment_data (not a crash) for a make that doesn't exist in car_makes at all", async () => {
    const result = await findCompatibleInStock(ownerClient, { make: nonexistentMake, model: viosModel });
    expect(result.status).toBe("no_fitment_data");
  });

  test("resolves a model-only query directly when only one make has that model", async () => {
    const result = await findCompatibleInStock(ownerClient, { model: viosModel });
    expect(result.status).not.toBe("ambiguous");
  });

  test("returns ambiguous with candidate makes when a model-only query matches more than one make", async () => {
    const result = await findCompatibleInStock(ownerClient, { model: civicModel });
    expect(result.status).toBe("ambiguous");
    expect((result as { candidateMakes: string[] }).candidateMakes.slice().sort()).toEqual(["Honda", "Toyota"]);
  });

  test("matches a year_to_present fitment for any year at or after year_from", async () => {
    const result = await findCompatibleInStock(ownerClient, { make: "Nissan", model: terraModel, year: 2024 });
    expect(result.status).not.toBe("no_fitment_data");
  });

  test("treats a fitment with no year data as matching regardless of the given year", async () => {
    const result = await findCompatibleInStock(ownerClient, { make: "Mitsubishi", model: monteroModel, year: 1999 });
    expect(result.status).not.toBe("no_fitment_data");
  });

  test("make match is case-insensitive", async () => {
    const result = await findCompatibleInStock(ownerClient, { make: "toyota", model: viosModel, year: 2012 });
    expect(result.status).toBe("in_stock");
  });
});

// getReportTotals takes `settings` as a parameter rather than fetching it
// itself (see the plan's Task 3 interface), so these tests pass literal
// CostSettingsLike objects instead of touching the real, shared
// `app_settings` row — no toggle-and-restore needed here.
describe("getReportTotals", () => {
  const admin = createAdminClient();
  let ownerClient: ReturnType<typeof createAnonClient>;
  let assistantClient: ReturnType<typeof createAnonClient>;
  let OWNER_ID: string;
  let ASSISTANT_ID: string;

  const today = new Date().toISOString().slice(0, 10);
  const [todayYear, todayMonth] = today.split("-").map(Number);

  // A known-cost purchase seeded on `today` — lets the real-value test
  // below pin both period routing (day/month/year all include it) and
  // field mapping (purchases carries this, stockOutValue doesn't), not
  // just "some totals object came back" (review finding #6).
  const KNOWN_QTY = 7;
  const KNOWN_UNIT_COST = 111;
  const KNOWN_PURCHASE_TOTAL = KNOWN_QTY * KNOWN_UNIT_COST;
  let itemId: string;
  let categoryId: string;

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    const ownerEmail = `test-report-totals-owner-${runId}@example.com`;
    const assistantEmail = `test-report-totals-assistant-${runId}@example.com`;

    const { data: owner } = await admin.auth.admin.createUser({
      email: ownerEmail,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    OWNER_ID = owner!.user!.id;

    const { data: assistant } = await admin.auth.admin.createUser({
      email: assistantEmail,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "assistant" },
    });
    ASSISTANT_ID = assistant!.user!.id;

    ownerClient = createAnonClient();
    const { error: ownerSignInError } = await ownerClient.auth.signInWithPassword({
      email: ownerEmail,
      password: PASSWORD,
    });
    if (ownerSignInError) throw ownerSignInError;

    assistantClient = createAnonClient();
    const { error: assistantSignInError } = await assistantClient.auth.signInWithPassword({
      email: assistantEmail,
      password: PASSWORD,
    });
    if (assistantSignInError) throw assistantSignInError;

    const category = await createCategory(admin, OWNER_ID, `ReportTotals-${runId}`);
    categoryId = category.id;
    const item = await createItem(admin, OWNER_ID, {
      name: `Report Totals Item ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    itemId = item.id;
    await recordStockIn(admin, OWNER_ID, {
      itemId,
      qty: KNOWN_QTY,
      unitCost: KNOWN_UNIT_COST,
      batchDate: today,
    });
  });

  afterAll(async () => {
    await admin.from("stock_movements").delete().eq("item_id", itemId);
    await admin.from("batches").delete().eq("item_id", itemId);
    await admin.from("audit_log").delete().eq("actor_id", OWNER_ID);
    await admin.from("items").delete().eq("id", itemId);
    await admin.from("categories").delete().eq("id", categoryId);
    await admin.auth.admin.deleteUser(OWNER_ID);
    await admin.auth.admin.deleteUser(ASSISTANT_ID);
  });

  test("owner role gets totals for a day", async () => {
    const result = await getReportTotals(ownerClient, admin, "owner", { showCostToAssistant: false }, { period: "day", date: today });
    expect(result.permitted).toBe(true);
    expect(result.totals).toBeDefined();
  });

  test("assistant role without show_cost_to_assistant gets permitted:false and no totals", async () => {
    const result = await getReportTotals(assistantClient, admin, "assistant", { showCostToAssistant: false }, { period: "day", date: today });
    expect(result).toEqual({ permitted: false });
  });

  test("assistant role WITH show_cost_to_assistant gets totals", async () => {
    const result = await getReportTotals(assistantClient, admin, "assistant", { showCostToAssistant: true }, { period: "day", date: today });
    expect(result.permitted).toBe(true);
    expect(result.totals).toBeDefined();
  });

  test("month period rolls up via getMonthlyReport", async () => {
    const result = await getReportTotals(ownerClient, admin, "owner", { showCostToAssistant: false }, { period: "month", year: todayYear, month: todayMonth });
    expect(result.permitted).toBe(true);
    expect(result.totals).toBeDefined();
  });

  test("year period rolls up via getAnnualReport", async () => {
    const result = await getReportTotals(ownerClient, admin, "owner", { showCostToAssistant: false }, { period: "year", year: todayYear });
    expect(result.permitted).toBe(true);
    expect(result.totals).toBeDefined();
  });

  test("returns the actual seeded purchase total, not just a defined object, for every period", async () => {
    const day = await getReportTotals(ownerClient, admin, "owner", { showCostToAssistant: false }, { period: "day", date: today });
    expect(day.totals?.purchases).toBe(KNOWN_PURCHASE_TOTAL);
    expect(day.totals?.stockOutValue).toBe(0);

    const month = await getReportTotals(ownerClient, admin, "owner", { showCostToAssistant: false }, { period: "month", year: todayYear, month: todayMonth });
    expect(month.totals?.purchases).toBeGreaterThanOrEqual(KNOWN_PURCHASE_TOTAL);

    const year = await getReportTotals(ownerClient, admin, "owner", { showCostToAssistant: false }, { period: "year", year: todayYear });
    expect(year.totals?.purchases).toBeGreaterThanOrEqual(KNOWN_PURCHASE_TOTAL);
  });
});

describe("getStockMovementTotals", () => {
  // Own admin/item/category on a date (2032-05-10) untouched by any other
  // test in this file — this function is shop-wide (no item filter), so
  // reusing a date another test already seeds would double-count.
  const admin = createAdminClient();
  let OWNER_ID: string;
  let itemId: string;
  let categoryId: string;

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    const { data: owner } = await admin.auth.admin.createUser({
      email: `test-sq-movement-totals-owner-${runId}@example.com`,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    OWNER_ID = owner!.user!.id;

    const category = await createCategory(admin, OWNER_ID, `SQMovementTotals-${runId}`);
    categoryId = category.id;
    const item = await createItem(admin, OWNER_ID, {
      name: `SQ Movement Totals Item ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    itemId = item.id;

    await recordStockIn(admin, OWNER_ID, {
      itemId,
      qty: 6,
      unitCost: 10,
      batchDate: "2032-05-10",
    });
    await recordStockOut(admin, OWNER_ID, {
      itemId,
      qty: 2,
      movementDate: "2032-05-10",
    });
  });

  afterAll(async () => {
    const { data: batchRows } = await admin.from("batches").select("id").eq("item_id", itemId);
    const batchIds = (batchRows ?? []).map((b) => b.id);
    if (batchIds.length > 0) {
      await admin.from("movement_allocations").delete().in("batch_id", batchIds);
    }
    await admin.from("stock_movements").delete().eq("item_id", itemId);
    await admin.from("batches").delete().eq("item_id", itemId);
    await admin.from("audit_log").delete().eq("actor_id", OWNER_ID);
    await admin.from("items").delete().eq("id", itemId);
    await admin.from("categories").delete().eq("id", categoryId);
    await admin.auth.admin.deleteUser(OWNER_ID);
  });

  test("returns shop-wide IN/OUT quantity totals, not cost-gated", async () => {
    const result = await getStockMovementTotals(admin, { period: "day", date: "2032-05-10" });
    expect(result).toEqual({ qtyIn: 6, qtyOut: 2 });
  });
});

describe("getItemActivityForPeriod", () => {
  // Own admin/items/users on April 2033 (untouched anywhere else in this
  // file). itemA has activity on two different days in the same month,
  // to prove per-item totals merge across days, not just within one.
  // itemC never moves, to prove an inactive item is simply absent.
  const admin = createAdminClient();
  let ownerClient: ReturnType<typeof createAnonClient>;
  let assistantClient: ReturnType<typeof createAnonClient>;
  let OWNER_ID: string;
  let ASSISTANT_ID: string;
  let itemAId: string;
  let itemBId: string;
  let itemCId: string;
  let categoryId: string;

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    const { data: owner } = await admin.auth.admin.createUser({
      email: `test-item-activity-owner-${runId}@example.com`,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    OWNER_ID = owner!.user!.id;
    const { data: assistant } = await admin.auth.admin.createUser({
      email: `test-item-activity-assistant-${runId}@example.com`,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "assistant" },
    });
    ASSISTANT_ID = assistant!.user!.id;

    ownerClient = createAnonClient();
    await ownerClient.auth.signInWithPassword({
      email: `test-item-activity-owner-${runId}@example.com`,
      password: PASSWORD,
    });
    assistantClient = createAnonClient();
    await assistantClient.auth.signInWithPassword({
      email: `test-item-activity-assistant-${runId}@example.com`,
      password: PASSWORD,
    });

    const category = await createCategory(admin, OWNER_ID, `ItemActivity-${runId}`);
    categoryId = category.id;

    const itemA = await createItem(admin, OWNER_ID, {
      name: `Item Activity A ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    itemAId = itemA.id;
    const itemB = await createItem(admin, OWNER_ID, {
      name: `Item Activity B ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    itemBId = itemB.id;
    const itemC = await createItem(admin, OWNER_ID, {
      name: `Item Activity C ${runId}`,
      categoryId: category.id,
      unit: "pcs",
    });
    itemCId = itemC.id;

    await recordStockIn(admin, OWNER_ID, {
      itemId: itemAId,
      qty: 10,
      unitCost: 20,
      batchDate: "2033-04-05",
    });
    await recordStockOut(admin, OWNER_ID, { itemId: itemAId, qty: 3, movementDate: "2033-04-05" });
    await recordStockOut(admin, OWNER_ID, { itemId: itemAId, qty: 2, movementDate: "2033-04-15" });

    await recordStockIn(admin, OWNER_ID, {
      itemId: itemBId,
      qty: 5,
      unitCost: 50,
      batchDate: "2033-04-10",
    });
  });

  afterAll(async () => {
    const itemIds = [itemAId, itemBId, itemCId];
    const { data: batchRows } = await admin.from("batches").select("id").in("item_id", itemIds);
    const batchIds = (batchRows ?? []).map((b) => b.id);
    if (batchIds.length > 0) {
      await admin.from("movement_allocations").delete().in("batch_id", batchIds);
    }
    await admin.from("stock_movements").delete().in("item_id", itemIds);
    await admin.from("batches").delete().in("item_id", itemIds);
    await admin.from("audit_log").delete().eq("actor_id", OWNER_ID);
    await admin.from("items").delete().in("id", itemIds);
    await admin.from("categories").delete().eq("id", categoryId);
    await admin.auth.admin.deleteUser(OWNER_ID);
    await admin.auth.admin.deleteUser(ASSISTANT_ID);
  });

  test("owner sees per-item quantities and cost, merged across days in the month", async () => {
    const result = await getItemActivityForPeriod(
      ownerClient,
      admin,
      "owner",
      { showCostToAssistant: false },
      { period: "month", year: 2033, month: 4 }
    );

    const itemA = result.find((r) => r.itemId === itemAId)!;
    expect(itemA.qtyIn).toBe(10);
    expect(itemA.qtyOut).toBe(5); // 3 (Apr 5) + 2 (Apr 15)
    expect(itemA.costIn).toBe(200); // 10 * 20
    expect(itemA.costOut).toBe(100); // 3*20 + 2*20

    const itemB = result.find((r) => r.itemId === itemBId)!;
    expect(itemB.qtyIn).toBe(5);
    expect(itemB.qtyOut).toBe(0);
    expect(itemB.costIn).toBe(250);
  });

  test("an item with no activity in the period is absent from the list", async () => {
    const result = await getItemActivityForPeriod(
      ownerClient,
      admin,
      "owner",
      { showCostToAssistant: false },
      { period: "month", year: 2033, month: 4 }
    );
    expect(result.find((r) => r.itemId === itemCId)).toBeUndefined();
  });

  test("a caller who can't see cost gets quantities but no cost keys at all", async () => {
    const result = await getItemActivityForPeriod(
      assistantClient,
      admin,
      "assistant",
      { showCostToAssistant: false },
      { period: "month", year: 2033, month: 4 }
    );
    const itemA = result.find((r) => r.itemId === itemAId)!;
    expect(itemA.qtyIn).toBe(10);
    expect(itemA.qtyOut).toBe(5);
    expect(itemA).not.toHaveProperty("costIn");
    expect(itemA).not.toHaveProperty("costOut");
  });

  test("day period returns just that day's per-item totals", async () => {
    const result = await getItemActivityForPeriod(
      ownerClient,
      admin,
      "owner",
      { showCostToAssistant: false },
      { period: "day", date: "2033-04-05" }
    );
    expect(result.find((r) => r.itemId === itemAId)).toMatchObject({ qtyIn: 10, qtyOut: 3 });
    expect(result.find((r) => r.itemId === itemBId)).toBeUndefined();
  });
});
