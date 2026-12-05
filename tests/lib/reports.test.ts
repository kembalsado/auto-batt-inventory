import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { createItem } from "@/lib/items";
import { createCategory } from "@/lib/categories";
import { recordStockIn, recordStockOut, voidMovement } from "@/lib/movements";
import {
  getPurchasesByDate,
  getStockOutValueByDate,
  getDailyReport,
  getMonthlyReport,
  getAnnualReport,
  getItemActivityByDate,
  getItemActivityByDateRange,
  getTopMoversByDateRange,
  getStockMovementTotals,
  parseReportsViewParams,
} from "@/lib/reports";

// Plain anon-key client used to sign in as a real user and exercise RLS /
// batches_for_viewer's auth.uid()-based cost gate, as opposed to `admin`
// below (service-role, bypasses RLS and has no auth.uid() at all). See
// tests/lib/cost-visibility.test.ts for the original pattern this copies.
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

describe("getPurchasesByDate / getStockOutValueByDate", () => {
  // `admin` seeds data and is the required `adminSupabase` argument to
  // getStockOutValueByDate (the only function allowed to read
  // movement_allocations). `ownerClient` is a real signed-in owner
  // session — the required `supabase` argument to getPurchasesByDate.
  //
  // getPurchasesByDate must NOT be called with `admin`: batches_for_viewer's
  // cost gate resolves against auth.uid(), which is null for the
  // service-role client, so it would silently return unit_cost: null for
  // every batch regardless of role. Signing in as an owner sidesteps any
  // dependency on app_settings.show_cost_to_assistant entirely (an owner
  // sees cost unconditionally).
  const admin = createAdminClient();
  let ownerClient: ReturnType<typeof createAnonClient>;

  const createdItemIds: string[] = [];
  const createdCategoryIds: string[] = [];
  let OWNER_ID: string;
  let OWNER_EMAIL: string;
  let itemId: string;

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    OWNER_EMAIL = `test-reports-owner-${runId}@example.com`;

    const { data: user } = await admin.auth.admin.createUser({
      email: OWNER_EMAIL,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    OWNER_ID = user!.user!.id;

    ownerClient = createAnonClient();
    const { error: signInError } = await ownerClient.auth.signInWithPassword({
      email: OWNER_EMAIL,
      password: PASSWORD,
    });
    if (signInError) {
      throw signInError;
    }

    const category = await createCategory(admin, OWNER_ID, `Reports-${runId}`);
    createdCategoryIds.push(category.id);

    const item = await createItem(admin, OWNER_ID, {
      name: "Reports Test Item",
      categoryId: category.id,
      unit: "pcs",
    });
    itemId = item.id;
    createdItemIds.push(itemId);
  });

  afterAll(async () => {
    // FK order matters: movement_allocations references both
    // stock_movements and batches (both non-cascading), so it must go
    // first — see tests/lib/calendar.test.ts's cleanup for the same
    // reasoning.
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
      ["audit_log", () => admin.from("audit_log").delete().eq("actor_id", OWNER_ID)],
      ["items", () => admin.from("items").delete().in("id", createdItemIds)],
      ["categories", () => admin.from("categories").delete().in("id", createdCategoryIds)],
      ["profiles", () => admin.from("profiles").delete().eq("id", OWNER_ID)],
    ];
    for (const [table, run] of steps) {
      const { error } = await run();
      if (error) {
        throw new Error(`reports.test.ts cleanup failed deleting ${table}: ${JSON.stringify(error)}`);
      }
    }
    await admin.auth.admin.deleteUser(OWNER_ID);
  });

  describe("getPurchasesByDate", () => {
    test("sums real-purchase cost per day, across items, for one bulk range", async () => {
      const runId = randomUUID().slice(0, 8);
      const category = await createCategory(admin, OWNER_ID, `Reports-B-${runId}`);
      createdCategoryIds.push(category.id);
      const itemB = await createItem(admin, OWNER_ID, {
        name: "Reports Test Item B",
        categoryId: category.id,
        unit: "pcs",
      });
      createdItemIds.push(itemB.id);

      await recordStockIn(admin, OWNER_ID, {
        itemId,
        qty: 10,
        unitCost: 100,
        batchDate: "2026-11-12",
      });
      await recordStockIn(admin, OWNER_ID, {
        itemId: itemB.id,
        qty: 5,
        unitCost: 50,
        batchDate: "2026-11-12",
      });
      // A different day — must not merge into Nov 12.
      await recordStockIn(admin, OWNER_ID, {
        itemId,
        qty: 2,
        unitCost: 100,
        batchDate: "2026-11-20",
      });
      // Outside the queried range entirely — must not appear.
      await recordStockIn(admin, OWNER_ID, {
        itemId,
        qty: 1,
        unitCost: 100,
        batchDate: "2026-10-31",
      });

      const result = await getPurchasesByDate(ownerClient, "2026-11-01", "2026-11-30");
      expect(result.get("2026-11-12")).toBe(1250); // 10*100 + 5*50
      expect(result.get("2026-11-20")).toBe(200);
      expect(result.has("2026-10-31")).toBe(false);
    });

    test("excludes opening-stock imports from Purchases", async () => {
      const openingStockDate = "2026-11-15";

      const { data: batch, error: batchError } = await admin
        .from("batches")
        .insert({
          item_id: itemId,
          batch_date: openingStockDate,
          qty_received: 3,
          qty_remaining: 3,
          unit_cost: 77,
          source: "opening_stock",
          created_by: OWNER_ID,
        })
        .select("id")
        .single();
      if (batchError) {
        throw batchError;
      }

      const { error: movementError } = await admin.from("stock_movements").insert({
        item_id: itemId,
        type: "IN",
        quantity: 3,
        batch_id: batch.id,
        movement_date: openingStockDate,
        created_by: OWNER_ID,
      });
      if (movementError) {
        throw movementError;
      }

      const result = await getPurchasesByDate(ownerClient, "2026-11-01", "2026-11-30");
      expect(result.has(openingStockDate)).toBe(false);
    });

    test("a voided IN movement contributes nothing", async () => {
      const { movementId } = await recordStockIn(admin, OWNER_ID, {
        itemId,
        qty: 7,
        unitCost: 10,
        batchDate: "2026-11-25",
      });
      await voidMovement(admin, OWNER_ID, movementId);

      const result = await getPurchasesByDate(ownerClient, "2026-11-01", "2026-11-30");
      expect(result.has("2026-11-25")).toBe(false);
    });

    test(
      "chunks/pages the batches_for_viewer lookup so more than one chunk's worth of batches still sums correctly (Finding 1 regression)",
      async () => {
        // Forces getPurchasesByDate's batches_for_viewer lookup through
        // more than one internal chunk (lib/reports.ts's CHUNK_SIZE = 150):
        // 170 distinct batches on the same item/date means 170 distinct
        // batch_ids collected from the movements step, split into two
        // `.in(...)` chunks (150 + 20) by `fetchAllForIds`. This doesn't
        // reach PostgREST's real HTTP-414 threshold (~216 ids) or its
        // 1000-row cap — it doesn't need to — it proves the chunking/
        // paging loop itself correctly merges every chunk's rows instead
        // of silently dropping any of them, which is the actual
        // regression Finding 1 of the branch-wide review called out.
        const runId = randomUUID().slice(0, 8);
        const category = await createCategory(admin, OWNER_ID, `Reports-Chunk-${runId}`);
        createdCategoryIds.push(category.id);
        const chunkItem = await createItem(admin, OWNER_ID, {
          name: "Reports Chunking Test Item",
          categoryId: category.id,
          unit: "pcs",
        });
        createdItemIds.push(chunkItem.id);

        const BATCH_COUNT = 170;
        const batchDate = "2026-08-15";
        for (let i = 0; i < BATCH_COUNT; i++) {
          await recordStockIn(admin, OWNER_ID, {
            itemId: chunkItem.id,
            qty: 1,
            unitCost: 1,
            batchDate,
          });
        }

        const result = await getPurchasesByDate(ownerClient, "2026-08-01", "2026-08-31");
        // Each batch contributes 1*1 = 1; a dropped chunk (e.g. only the
        // first 150) would under-report this total rather than error, the
        // same silent-truncation shape as the real bug.
        expect(result.get(batchDate)).toBe(BATCH_COUNT);
      },
      60000
    );
  });

  describe("getStockOutValueByDate", () => {
    test("sums FIFO allocation cost per day, across items, for one bulk range", async () => {
      await recordStockIn(admin, OWNER_ID, {
        itemId,
        qty: 10,
        unitCost: 100,
        batchDate: "2026-11-01",
      });
      await recordStockOut(admin, OWNER_ID, {
        itemId,
        qty: 4,
        movementDate: "2026-11-05",
      });

      const result = await getStockOutValueByDate(admin, "2026-11-01", "2026-11-30");
      expect(result.get("2026-11-05")).toBe(400); // 4 * 100
    });

    test("a voided OUT movement contributes nothing, even though its movement_allocations rows still exist", async () => {
      const { movementId } = await recordStockOut(admin, OWNER_ID, {
        itemId,
        qty: 4,
        movementDate: "2026-11-06",
      });
      await voidMovement(admin, OWNER_ID, movementId);

      const result = await getStockOutValueByDate(admin, "2026-11-01", "2026-11-30");
      expect(result.has("2026-11-06")).toBe(false);
    });
  });

  test("an empty range returns an empty map, not an error", async () => {
    const purchases = await getPurchasesByDate(ownerClient, "2099-01-01", "2099-01-31");
    const stockOut = await getStockOutValueByDate(admin, "2099-01-01", "2099-01-31");
    expect(purchases.size).toBe(0);
    expect(stockOut.size).toBe(0);
  });

  describe("getItemActivityByDate", () => {
    test("reports qty and cost per item, separating IN and OUT on the same date", async () => {
      const runId = randomUUID().slice(0, 8);
      const category = await createCategory(admin, OWNER_ID, `ItemActivity-${runId}`);
      createdCategoryIds.push(category.id);
      const item = await createItem(admin, OWNER_ID, {
        name: "Item Activity Test Item",
        categoryId: category.id,
        unit: "pcs",
      });
      createdItemIds.push(item.id);

      await recordStockIn(admin, OWNER_ID, {
        itemId: item.id,
        qty: 10,
        unitCost: 100,
        batchDate: "2026-11-20",
      });
      await recordStockOut(admin, OWNER_ID, {
        itemId: item.id,
        qty: 3,
        movementDate: "2026-11-20",
      });

      const result = await getItemActivityByDate(ownerClient, admin, "2026-11-20");
      const row = result.find((r) => r.itemId === item.id)!;
      expect(row.name).toBe("Item Activity Test Item");
      expect(row.sku).toBe(item.sku);
      expect(row.movements).toHaveLength(2);

      const [inMovement, outMovement] = row.movements;
      expect(inMovement.type).toBe("IN");
      expect(inMovement.quantity).toBe(10);
      expect(inMovement.cost).toBe(1000);
      expect(outMovement.type).toBe("OUT");
      expect(outMovement.quantity).toBe(3);
      expect(outMovement.cost).toBe(300); // FIFO: 3 * 100
    });

    test("a day with no qualifying movement returns an empty array", async () => {
      const result = await getItemActivityByDate(ownerClient, admin, "2020-01-01");
      expect(result).toEqual([]);
    });

    test("a voided movement contributes nothing", async () => {
      const { movementId } = await recordStockIn(admin, OWNER_ID, {
        itemId,
        qty: 7,
        unitCost: 10,
        batchDate: "2026-11-21",
      });
      await voidMovement(admin, OWNER_ID, movementId);

      const result = await getItemActivityByDate(ownerClient, admin, "2026-11-21");
      expect(result.find((r) => r.itemId === itemId)).toBeUndefined();
    });

    test("an opening-stock import shows qty with zero cost, not excluded", async () => {
      const openingStockDate = "2026-11-22";
      const { data: batch, error: batchError } = await admin
        .from("batches")
        .insert({
          item_id: itemId,
          batch_date: openingStockDate,
          qty_received: 5,
          qty_remaining: 5,
          unit_cost: 77,
          source: "opening_stock",
          created_by: OWNER_ID,
        })
        .select("id")
        .single();
      if (batchError) throw batchError;

      const { error: movementError } = await admin.from("stock_movements").insert({
        item_id: itemId,
        type: "IN",
        quantity: 5,
        batch_id: batch.id,
        movement_date: openingStockDate,
        created_by: OWNER_ID,
      });
      if (movementError) throw movementError;

      const result = await getItemActivityByDate(ownerClient, admin, openingStockDate);
      const row = result.find((r) => r.itemId === itemId)!;
      expect(row.movements).toHaveLength(1);
      expect(row.movements[0].quantity).toBe(5);
      expect(row.movements[0].cost).toBe(0);
    });

    test("a deactivated item that moved stock still appears", async () => {
      const runId = randomUUID().slice(0, 8);
      const category = await createCategory(admin, OWNER_ID, `ItemActivity-Deact-${runId}`);
      createdCategoryIds.push(category.id);
      const item = await createItem(admin, OWNER_ID, {
        name: "Deactivated Item",
        categoryId: category.id,
        unit: "pcs",
      });
      createdItemIds.push(item.id);

      await recordStockIn(admin, OWNER_ID, {
        itemId: item.id,
        qty: 2,
        unitCost: 50,
        batchDate: "2026-11-23",
      });
      await admin.from("items").update({ is_active: false }).eq("id", item.id);

      const result = await getItemActivityByDate(ownerClient, admin, "2026-11-23");
      const row = result.find((r) => r.itemId === item.id)!;
      expect(row.movements).toHaveLength(1);
      expect(row.movements[0].quantity).toBe(2);
      expect(row.movements[0].cost).toBe(100);
    });

    test(
      "per-item cost sums equal getPurchasesByDate/getStockOutValueByDate's totals for the same date (Finding 1 regression)",
      async () => {
        // Locks in the sum-equality invariant the Finding-1 paging fix
        // protects: getItemActivityByDate's per-item costIn/costOut must
        // always roll up to the exact same single-day totals
        // getPurchasesByDate/getStockOutValueByDate compute independently,
        // across two or more items on one date, each with both an IN and
        // an OUT movement.
        const runId = randomUUID().slice(0, 8);
        const date = "2026-11-24";

        const categoryA = await createCategory(admin, OWNER_ID, `ItemActivity-SumA-${runId}`);
        createdCategoryIds.push(categoryA.id);
        const itemA = await createItem(admin, OWNER_ID, {
          name: "Item Activity Sum Test A",
          categoryId: categoryA.id,
          unit: "pcs",
        });
        createdItemIds.push(itemA.id);

        const categoryB = await createCategory(admin, OWNER_ID, `ItemActivity-SumB-${runId}`);
        createdCategoryIds.push(categoryB.id);
        const itemB = await createItem(admin, OWNER_ID, {
          name: "Item Activity Sum Test B",
          categoryId: categoryB.id,
          unit: "pcs",
        });
        createdItemIds.push(itemB.id);

        await recordStockIn(admin, OWNER_ID, {
          itemId: itemA.id,
          qty: 6,
          unitCost: 50,
          batchDate: date,
        });
        await recordStockIn(admin, OWNER_ID, {
          itemId: itemB.id,
          qty: 4,
          unitCost: 25,
          batchDate: date,
        });
        await recordStockOut(admin, OWNER_ID, {
          itemId: itemA.id,
          qty: 2,
          movementDate: date,
        });
        await recordStockOut(admin, OWNER_ID, {
          itemId: itemB.id,
          qty: 1,
          movementDate: date,
        });

        const [itemActivity, purchasesByDate, stockOutByDate] = await Promise.all([
          getItemActivityByDate(ownerClient, admin, date),
          getPurchasesByDate(ownerClient, date, date),
          getStockOutValueByDate(admin, date, date),
        ]);

        const costInSum = itemActivity.reduce(
          (sum, r) => sum + r.movements.filter((m) => m.type === "IN").reduce((s, m) => s + m.cost, 0),
          0
        );
        const costOutSum = itemActivity.reduce(
          (sum, r) => sum + r.movements.filter((m) => m.type === "OUT").reduce((s, m) => s + m.cost, 0),
          0
        );

        expect(costInSum).toBeGreaterThan(0);
        expect(costOutSum).toBeGreaterThan(0);
        expect(costInSum).toBe(purchasesByDate.get(date) ?? 0);
        expect(costOutSum).toBe(stockOutByDate.get(date) ?? 0);
      }
    );

    test("movements are sorted chronologically by occurredAt, across both IN and OUT, regardless of insertion order", async () => {
      const runId = randomUUID().slice(0, 8);
      const date = "2026-11-25";

      const category = await createCategory(admin, OWNER_ID, `ItemActivity-Sort-${runId}`);
      createdCategoryIds.push(category.id);
      const item = await createItem(admin, OWNER_ID, {
        name: "Item Activity Sort Test",
        categoryId: category.id,
        unit: "pcs",
      });
      createdItemIds.push(item.id);

      // Inserted IN first, but with a LATER created_at than the OUT
      // inserted second below — proves the result sorts by occurredAt,
      // not by insertion order or by type (IN before OUT).
      const { data: batch, error: batchError } = await admin
        .from("batches")
        .insert({
          item_id: item.id,
          batch_date: date,
          qty_received: 5,
          qty_remaining: 5,
          unit_cost: 20,
          source: "purchase",
          created_by: OWNER_ID,
        })
        .select("id")
        .single();
      if (batchError) throw batchError;

      const { error: inError } = await admin.from("stock_movements").insert({
        item_id: item.id,
        type: "IN",
        quantity: 5,
        batch_id: batch.id,
        movement_date: date,
        created_at: "2026-11-25T05:00:00Z",
        created_by: OWNER_ID,
      });
      if (inError) throw inError;

      const { error: outError } = await admin.from("stock_movements").insert({
        item_id: item.id,
        type: "OUT",
        quantity: 1,
        movement_date: date,
        created_at: "2026-11-25T01:00:00Z",
        created_by: OWNER_ID,
      });
      if (outError) throw outError;

      const result = await getItemActivityByDate(ownerClient, admin, date);
      const row = result.find((r) => r.itemId === item.id)!;

      expect(row.movements.map((m) => m.type)).toEqual(["OUT", "IN"]);
      expect(new Date(row.movements[0].occurredAt).getTime()).toBeLessThan(
        new Date(row.movements[1].occurredAt).getTime()
      );
    });
  });

  describe("getItemActivityByDateRange", () => {
    // Dates in this block all live in 2026-09, untouched by every other
    // fixture in this file (see the grep that confirmed this before
    // writing these tests) — getPurchasesByDate/getStockOutValueByDate
    // (used by the sum-equality test below) scan stock_movements/
    // movement_allocations globally, not per-owner, so a shared or
    // reused date range here would silently pick up another test's data.

    test("groups each date in the range separately, chronologically ordered, with no entry for a day with no activity", async () => {
      const runId = randomUUID().slice(0, 8);
      const category = await createCategory(admin, OWNER_ID, `ItemActivityRange-${runId}`);
      createdCategoryIds.push(category.id);
      const item = await createItem(admin, OWNER_ID, {
        name: "Item Activity Range Test Item",
        categoryId: category.id,
        unit: "pcs",
      });
      createdItemIds.push(item.id);

      await recordStockIn(admin, OWNER_ID, {
        itemId: item.id,
        qty: 8,
        unitCost: 50,
        batchDate: "2026-09-01",
      });
      await recordStockOut(admin, OWNER_ID, {
        itemId: item.id,
        qty: 2,
        movementDate: "2026-09-03",
      });

      const result = await getItemActivityByDateRange(ownerClient, admin, "2026-09-01", "2026-09-03");

      expect(result.map((r) => r.date)).toEqual(["2026-09-01", "2026-09-03"]);

      const day1 = result.find((r) => r.date === "2026-09-01")!;
      const day1Row = day1.items.find((r) => r.itemId === item.id)!;
      expect(day1Row.movements).toHaveLength(1);
      expect(day1Row.movements[0]).toMatchObject({ type: "IN", quantity: 8, cost: 400 });

      const day3 = result.find((r) => r.date === "2026-09-03")!;
      const day3Row = day3.items.find((r) => r.itemId === item.id)!;
      expect(day3Row.movements).toHaveLength(1);
      expect(day3Row.movements[0]).toMatchObject({ type: "OUT", quantity: 2, cost: 100 });
    });

    test("a range with no qualifying movement anywhere returns an empty array", async () => {
      const result = await getItemActivityByDateRange(ownerClient, admin, "2026-09-25", "2026-09-26");
      expect(result).toEqual([]);
    });

    test("a voided movement contributes nothing", async () => {
      const { movementId } = await recordStockIn(admin, OWNER_ID, {
        itemId,
        qty: 6,
        unitCost: 15,
        batchDate: "2026-09-10",
      });
      await voidMovement(admin, OWNER_ID, movementId);

      const result = await getItemActivityByDateRange(ownerClient, admin, "2026-09-10", "2026-09-10");
      const day = result.find((r) => r.date === "2026-09-10");
      expect(day?.items.find((r) => r.itemId === itemId)).toBeUndefined();
    });

    test("an opening-stock import shows qty with zero cost, not excluded", async () => {
      const openingStockDate = "2026-09-12";
      const { data: batch, error: batchError } = await admin
        .from("batches")
        .insert({
          item_id: itemId,
          batch_date: openingStockDate,
          qty_received: 9,
          qty_remaining: 9,
          unit_cost: 42,
          source: "opening_stock",
          created_by: OWNER_ID,
        })
        .select("id")
        .single();
      if (batchError) throw batchError;

      const { error: movementError } = await admin.from("stock_movements").insert({
        item_id: itemId,
        type: "IN",
        quantity: 9,
        batch_id: batch.id,
        movement_date: openingStockDate,
        created_by: OWNER_ID,
      });
      if (movementError) throw movementError;

      const result = await getItemActivityByDateRange(ownerClient, admin, openingStockDate, openingStockDate);
      const day = result.find((r) => r.date === openingStockDate)!;
      const row = day.items.find((r) => r.itemId === itemId)!;
      expect(row.movements).toHaveLength(1);
      expect(row.movements[0].quantity).toBe(9);
      expect(row.movements[0].cost).toBe(0);
    });

    test("per-item cost sums across the range equal getPurchasesByDate/getStockOutValueByDate's totals for the same range", async () => {
      const runId = randomUUID().slice(0, 8);
      const startDate = "2026-09-15";
      const endDate = "2026-09-16";

      const categoryA = await createCategory(admin, OWNER_ID, `ItemActivityRangeSumA-${runId}`);
      createdCategoryIds.push(categoryA.id);
      const itemA = await createItem(admin, OWNER_ID, {
        name: "Item Activity Range Sum Test A",
        categoryId: categoryA.id,
        unit: "pcs",
      });
      createdItemIds.push(itemA.id);

      const categoryB = await createCategory(admin, OWNER_ID, `ItemActivityRangeSumB-${runId}`);
      createdCategoryIds.push(categoryB.id);
      const itemB = await createItem(admin, OWNER_ID, {
        name: "Item Activity Range Sum Test B",
        categoryId: categoryB.id,
        unit: "pcs",
      });
      createdItemIds.push(itemB.id);

      await recordStockIn(admin, OWNER_ID, {
        itemId: itemA.id,
        qty: 5,
        unitCost: 40,
        batchDate: startDate,
      });
      await recordStockOut(admin, OWNER_ID, {
        itemId: itemA.id,
        qty: 1,
        movementDate: startDate,
      });
      await recordStockIn(admin, OWNER_ID, {
        itemId: itemB.id,
        qty: 3,
        unitCost: 30,
        batchDate: endDate,
      });
      await recordStockOut(admin, OWNER_ID, {
        itemId: itemB.id,
        qty: 2,
        movementDate: endDate,
      });

      const [rangeActivity, purchasesByDate, stockOutByDate] = await Promise.all([
        getItemActivityByDateRange(ownerClient, admin, startDate, endDate),
        getPurchasesByDate(ownerClient, startDate, endDate),
        getStockOutValueByDate(admin, startDate, endDate),
      ]);

      let costInSum = 0;
      let costOutSum = 0;
      for (const day of rangeActivity) {
        for (const row of day.items) {
          for (const movement of row.movements) {
            if (movement.type === "IN") {
              costInSum += movement.cost;
            } else {
              costOutSum += movement.cost;
            }
          }
        }
      }

      const purchasesTotal = Array.from(purchasesByDate.values()).reduce((s, v) => s + v, 0);
      const stockOutTotal = Array.from(stockOutByDate.values()).reduce((s, v) => s + v, 0);

      expect(costInSum).toBeGreaterThan(0);
      expect(costOutSum).toBeGreaterThan(0);
      expect(costInSum).toBe(purchasesTotal);
      expect(costOutSum).toBe(stockOutTotal);
    });
  });

  describe("getDailyReport / getMonthlyReport / getAnnualReport", () => {
    // Each test below uses a dedicated item on dates no other test in this
    // file (or Task 2's queries, which scan stock_movements/
    // movement_allocations globally, not per-owner) touches — 2026-06,
    // 2026-07, and 2027 are otherwise untouched by the fixtures above
    // (which live in 2026-10 and 2026-11), so FIFO allocation and date
    // bucketing can't pick up stray data from earlier tests in this file.
    async function makeCompositionItem(label: string) {
      const runId = randomUUID().slice(0, 8);
      const category = await createCategory(admin, OWNER_ID, `Reports-${label}-${runId}`);
      createdCategoryIds.push(category.id);
      const item = await createItem(admin, OWNER_ID, {
        name: `Reports Composition Item ${label}`,
        categoryId: category.id,
        unit: "pcs",
      });
      createdItemIds.push(item.id);
      return item.id;
    }

    test("getDailyReport returns one date's totals", async () => {
      const compositionItemId = await makeCompositionItem("daily");
      await recordStockIn(admin, OWNER_ID, {
        itemId: compositionItemId,
        qty: 10,
        unitCost: 100,
        batchDate: "2026-06-10",
      });
      await recordStockOut(admin, OWNER_ID, {
        itemId: compositionItemId,
        qty: 4,
        movementDate: "2026-06-10",
      });

      const report = await getDailyReport(ownerClient, admin, "2026-06-10");
      expect(report).toEqual({ date: "2026-06-10", purchases: 1000, stockOutValue: 400 });
    });

    test("getMonthlyReport rolls up every day of the month, zero-filled", async () => {
      const compositionItemId = await makeCompositionItem("monthly");
      await recordStockIn(admin, OWNER_ID, {
        itemId: compositionItemId,
        qty: 10,
        unitCost: 100,
        batchDate: "2026-07-12",
      });

      const report = await getMonthlyReport(ownerClient, admin, 2026, 7);
      expect(report.days).toHaveLength(31);
      expect(report.days.find((d) => d.date === "2026-07-01")).toEqual({
        date: "2026-07-01",
        purchases: 0,
        stockOutValue: 0,
      });
      expect(report.days.find((d) => d.date === "2026-07-12")).toEqual({
        date: "2026-07-12",
        purchases: 1000,
        stockOutValue: 0,
      });
      expect(report.purchases).toBe(1000);
      expect(report.stockOutValue).toBe(0);
    });

    test("getAnnualReport buckets the year's first and last day into the right months, and nothing outside 12 entries", async () => {
      const compositionItemId = await makeCompositionItem("annual");
      await recordStockIn(admin, OWNER_ID, {
        itemId: compositionItemId,
        qty: 1,
        unitCost: 10,
        batchDate: "2027-01-01",
      });
      await recordStockIn(admin, OWNER_ID, {
        itemId: compositionItemId,
        qty: 2,
        unitCost: 20,
        batchDate: "2027-12-31",
      });

      const report = await getAnnualReport(ownerClient, admin, 2027);
      expect(report.months).toHaveLength(12);
      expect(report.months[0]).toMatchObject({ month: 1, purchases: 10 });
      expect(report.months[11]).toMatchObject({ month: 12, purchases: 40 });
      expect(report.purchases).toBe(50);
    });

    test("getMonthlyReport handles a leap-year February with 29 days", async () => {
      const report = await getMonthlyReport(ownerClient, admin, 2028, 2);
      expect(report.days).toHaveLength(29);
      expect(report.days[0].date).toBe("2028-02-01");
      expect(report.days[28].date).toBe("2028-02-29");
    });

    test("an empty period returns real zeros, not undefined or an error", async () => {
      const report = await getMonthlyReport(ownerClient, admin, 2099, 1);
      expect(report.purchases).toBe(0);
      expect(report.stockOutValue).toBe(0);
      expect(report.days.every((d) => d.purchases === 0 && d.stockOutValue === 0)).toBe(true);
    });
  });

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
});

describe("getStockMovementTotals", () => {
  // Own admin/item/category, isolated to 2031 (untouched by every other
  // test in this file — checked via `grep -oE "202[0-9]-[0-9]{2}|20[3-9]
  // [0-9]-[0-9]{2}" tests/lib/reports.test.ts`) — same isolation
  // convention as `getTopMoversByDateRange` above.
  const admin = createAdminClient();
  let ownerClient: ReturnType<typeof createAnonClient>;
  let OWNER_ID: string;
  let itemId: string;
  let categoryId: string;

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    const email = `test-stock-movement-totals-owner-${runId}@example.com`;

    const { data: user } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    OWNER_ID = user!.user!.id;

    ownerClient = createAnonClient();
    const { error: signInError } = await ownerClient.auth.signInWithPassword({
      email,
      password: PASSWORD,
    });
    if (signInError) {
      throw signInError;
    }

    const category = await createCategory(admin, OWNER_ID, `StockMovementTotals-${runId}`);
    categoryId = category.id;
    const item = await createItem(admin, OWNER_ID, {
      name: "Stock Movement Totals Test Item",
      categoryId: category.id,
      unit: "pcs",
    });
    itemId = item.id;
  });

  afterAll(async () => {
    // FK order matters: movement_allocations references both
    // stock_movements and batches (both non-cascading), so it must go
    // first — same reasoning as the getPurchasesByDate/
    // getStockOutValueByDate block's own cleanup above. This block's
    // stock-outs create allocation rows (FIFO), so skipping this step
    // would leave stock_movements' delete failing on a FK violation —
    // silently, since this function's own callers don't check the
    // result — and every item/category/user below it un-deleted too.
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

  test("day period sums IN and OUT quantities for exactly that date", async () => {
    await recordStockIn(admin, OWNER_ID, {
      itemId,
      qty: 10,
      unitCost: 50,
      batchDate: "2031-03-05",
    });
    await recordStockOut(admin, OWNER_ID, {
      itemId,
      qty: 3,
      movementDate: "2031-03-05",
    });
    // A different day — must not be included.
    await recordStockOut(admin, OWNER_ID, {
      itemId,
      qty: 1,
      movementDate: "2031-03-06",
    });

    const result = await getStockMovementTotals(ownerClient, { period: "day", date: "2031-03-05" });
    expect(result).toEqual({ qtyIn: 10, qtyOut: 3 });
  });

  test("month period rolls up the whole month", async () => {
    const result = await getStockMovementTotals(ownerClient, {
      period: "month",
      year: 2031,
      month: 3,
    });
    expect(result).toEqual({ qtyIn: 10, qtyOut: 4 }); // 3 (Mar 5) + 1 (Mar 6)
  });

  test("year period rolls up the whole year", async () => {
    await recordStockOut(admin, OWNER_ID, {
      itemId,
      qty: 2,
      movementDate: "2031-11-20",
    });

    const result = await getStockMovementTotals(ownerClient, { period: "year", year: 2031 });
    expect(result).toEqual({ qtyIn: 10, qtyOut: 6 }); // 3 + 1 + 2
  });

  test("a voided movement contributes nothing", async () => {
    // Only 4 units remain at this point (10 stocked in, 6 already sold
    // across the earlier tests in this block) — must stay within that.
    const { movementId } = await recordStockOut(admin, OWNER_ID, {
      itemId,
      qty: 2,
      movementDate: "2031-07-15",
    });
    await voidMovement(admin, OWNER_ID, movementId);

    const result = await getStockMovementTotals(ownerClient, { period: "day", date: "2031-07-15" });
    expect(result).toEqual({ qtyIn: 0, qtyOut: 0 });
  });

  test("an empty period returns real zeros, not undefined or an error", async () => {
    const result = await getStockMovementTotals(ownerClient, { period: "year", year: 2099 });
    expect(result).toEqual({ qtyIn: 0, qtyOut: 0 });
  });
});

describe("parseReportsViewParams", () => {
  const today = "2026-11-22";

  test("defaults to month view, today's year/month/date, when no params are given", () => {
    expect(parseReportsViewParams({}, today)).toEqual({
      view: "month",
      date: "2026-11-22",
      year: 2026,
      month: 11,
    });
  });

  test('an invalid or missing view falls back to "month"', () => {
    expect(parseReportsViewParams({ view: "bogus" }, today).view).toBe("month");
    expect(parseReportsViewParams({}, today).view).toBe("month");
    expect(parseReportsViewParams({ view: "day" }, today).view).toBe("day");
    expect(parseReportsViewParams({ view: "year" }, today).view).toBe("year");
  });

  test("an invalid year falls back to today's year, a valid one is parsed", () => {
    expect(parseReportsViewParams({ year: "not-a-number" }, today).year).toBe(2026);
    expect(parseReportsViewParams({ year: "2020" }, today).year).toBe(2020);
  });

  test("an out-of-range or invalid month falls back to today's month, a valid one is parsed", () => {
    expect(parseReportsViewParams({ month: "0" }, today).month).toBe(11);
    expect(parseReportsViewParams({ month: "13" }, today).month).toBe(11);
    expect(parseReportsViewParams({ month: "x" }, today).month).toBe(11);
    expect(parseReportsViewParams({ month: "3" }, today).month).toBe(3);
  });

  test("an invalid date format falls back to today, a valid one is parsed", () => {
    expect(parseReportsViewParams({ date: "11-22-2026" }, today).date).toBe(today);
    expect(parseReportsViewParams({ date: "2026-01-05" }, today).date).toBe("2026-01-05");
  });
});
