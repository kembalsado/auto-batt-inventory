import { createAdminClient } from "@/lib/supabase/admin";
import { createCategory } from "@/lib/categories";
import { createCarMake } from "@/lib/car-makes";
import { createItem, listItems, updateItem, deleteItem } from "@/lib/items";
import { listFitmentsForItem } from "@/lib/item-fitments";
import { recordStockIn } from "@/lib/movements";
import { randomUUID } from "node:crypto";

// A real profile row is required: audit_log.actor_id has a FK to
// profiles(id) (recordAudit writes a row on every createItem call).
let ASSISTANT_ID: string;
let categoryId: string;

// Every item, category, car_make, and audit_log row created by this file's
// tests is tracked here and deleted in afterAll, so the suite is safely
// rerunnable without a manual `supabase db reset` (items.sku is unique, so
// a leftover row would otherwise fail the next run).
const createdItemIds: string[] = [];
const createdCategoryIds: string[] = [];
const createdMakeIds: string[] = [];

// Unique per run so reruns never collide on categories.name either.
const runId = randomUUID().slice(0, 8);

beforeAll(async () => {
  const admin = createAdminClient();
  const { data: assistant } = await admin.auth.admin.createUser({
    email: `test-items-assistant-${runId}@example.com`,
    password: "test-password-123",
    email_confirm: true,
    user_metadata: { role: "assistant" },
  });
  ASSISTANT_ID = assistant!.user!.id;

  const category = await createCategory(admin, ASSISTANT_ID, `Batteries-${runId}`);
  createdCategoryIds.push(category.id);
  categoryId = category.id;
});

afterAll(async () => {
  const admin = createAdminClient();
  // Deletion order matters: audit_log.actor_id -> profiles.id -> auth.users.id
  // are both non-cascading FKs, so audit_log rows must go first, then
  // profiles, then the auth user. items/categories have no FK pointing at
  // them from audit_log, but items must go before categories isn't
  // required here since category_id has no ON DELETE restrict... delete
  // items first anyway to be safe.
  //
  // batches/stock_movements.item_id also reference items with no cascade
  // — a single `items.delete().in(...)` is one SQL statement, so if ANY
  // tracked id still has batch/movement rows (the deleteItem
  // stock-history-blocked test's item), Postgres rolls back that whole
  // statement and deletes NOTHING, including every other otherwise-
  // deletable id in the same `in()` list. Clear history first.
  await admin.from("stock_movements").delete().in("item_id", createdItemIds);
  await admin.from("batches").delete().in("item_id", createdItemIds);
  await admin.from("items").delete().in("id", createdItemIds);
  await admin.from("car_makes").delete().in("id", createdMakeIds);
  await admin.from("categories").delete().in("id", createdCategoryIds);
  await admin.from("audit_log").delete().eq("actor_id", ASSISTANT_ID);
  await admin.from("profiles").delete().eq("id", ASSISTANT_ID);
  await admin.auth.admin.deleteUser(ASSISTANT_ID);
});

test("createItem assigns a generated SKU and records an audit log entry", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, {
    name: "12V Battery",
    categoryId,
    unit: "pcs",
    lowStockThreshold: 5,
  });
  createdItemIds.push(item.id);

  expect(item.sku).toMatch(/^AB\d{5,}$/);

  const { data: log } = await supabase
    .from("audit_log")
    .select("*")
    .eq("entity_id", item.id)
    .eq("action", "item.created")
    .single();
  expect(log?.action).toBe("item.created");
});

test("createItem assigns a distinct SKU to each new item", async () => {
  const supabase = createAdminClient();
  const itemA = await createItem(supabase, ASSISTANT_ID, {
    name: `Battery-A-${runId}`,
    categoryId,
    unit: "pcs",
  });
  createdItemIds.push(itemA.id);

  const itemB = await createItem(supabase, ASSISTANT_ID, {
    name: `Battery-B-${runId}`,
    categoryId,
    unit: "pcs",
  });
  createdItemIds.push(itemB.id);

  expect(itemA.sku).toMatch(/^AB\d{5,}$/);
  expect(itemB.sku).toMatch(/^AB\d{5,}$/);
  expect(itemA.sku).not.toBe(itemB.sku);
});

test("listItems returns created items", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, {
    name: "Alternator",
    categoryId,
    unit: "pcs",
  });
  createdItemIds.push(item.id);

  const items = await listItems(supabase);
  const skus = items.map((i) => i.sku);
  expect(skus).toContain(item.sku);
});

test("createItem writes fitments via replaceFitmentsForItem and they're readable afterward", async () => {
  const supabase = createAdminClient();
  const make = await createCarMake(supabase, ASSISTANT_ID, `ItemsFitment-Make-${runId}`);
  createdMakeIds.push(make.id);
  const item = await createItem(supabase, ASSISTANT_ID, {
    name: "Vehicle item", categoryId, unit: "pcs",
    fitments: [{ makeId: make.id, model: "Vios", variant: "1.3 E CVT", yearFrom: 2017, yearTo: 2017, yearToPresent: false }],
  });
  createdItemIds.push(item.id);
  const fitments = await listFitmentsForItem(supabase, item.id);
  expect(fitments).toHaveLength(1);
  expect(fitments[0]).toMatchObject({ makeId: make.id, model: "Vios", variant: "1.3 E CVT", yearFrom: 2017, yearTo: 2017, yearToPresent: false });
});

test("createItem with no fitments leaves the item with zero tags", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, { name: "General item", categoryId, unit: "pcs" });
  createdItemIds.push(item.id);
  expect(await listFitmentsForItem(supabase, item.id)).toEqual([]);
});

test("createItem leaves no orphaned item behind when the fitments write fails", async () => {
  // The item insert and the fitments write are two separate statements
  // with no surrounding transaction. A fitment referencing a make_id that
  // doesn't exist violates item_fitments' FK to car_makes, so the second
  // statement throws after the first has already committed. createItem
  // must then delete the item it just created — otherwise the user's
  // retry hits "duplicate SKU" on a tag-less, audit-less ghost row.
  const supabase = createAdminClient();
  const name = `Doomed-${runId}`;
  const missingMakeId = randomUUID();

  await expect(
    createItem(supabase, ASSISTANT_ID, {
      name, categoryId, unit: "pcs",
      fitments: [{ makeId: missingMakeId, model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }],
    })
  ).rejects.toThrow();

  const { data: survivors } = await supabase.from("items").select("id").eq("name", name);
  expect(survivors).toEqual([]);

  // The same name is therefore free again — the retry a real user makes.
  const retried = await createItem(supabase, ASSISTANT_ID, {
    name, categoryId, unit: "pcs",
  });
  createdItemIds.push(retried.id);
  expect(retried.sku).toMatch(/^AB\d{5,}$/);
});

test("updateItem changes an item's fields and writes an item.updated audit entry", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, {
    name: "Before", categoryId, unit: "pcs",
  });
  createdItemIds.push(item.id);
  const updated = await updateItem(supabase, ASSISTANT_ID, item.id, {
    name: "After", categoryId, unit: "pcs",
  });
  expect(updated.name).toBe("After");
  const { data: log } = await supabase
    .from("audit_log").select("*").eq("entity_id", item.id).eq("action", "item.updated").single();
  expect(log?.summary).toContain(item.sku);
});

test("deleteItem removes an item with no history and records an audit log entry", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, {
    name: "Delete Me",
    categoryId,
    unit: "pcs",
  });

  await deleteItem(supabase, ASSISTANT_ID, item.id);

  const { data } = await supabase.from("items").select("id").eq("id", item.id).maybeSingle();
  expect(data).toBeNull();

  const { data: log } = await supabase
    .from("audit_log")
    .select("*")
    .eq("entity_id", item.id)
    .eq("action", "item.deleted")
    .single();
  expect(log?.summary).toContain(item.sku);
});

test("deleteItem rejects deleting an item that already has stock history", async () => {
  const supabase = createAdminClient();
  const item = await createItem(supabase, ASSISTANT_ID, {
    name: "Blocks delete",
    categoryId,
    unit: "pcs",
  });
  createdItemIds.push(item.id);

  await recordStockIn(supabase, ASSISTANT_ID, {
    itemId: item.id,
    qty: 5,
    unitCost: 10,
    batchDate: "2026-01-01",
  });

  await expect(deleteItem(supabase, ASSISTANT_ID, item.id)).rejects.toThrow();

  const { data } = await supabase.from("items").select("id").eq("id", item.id).maybeSingle();
  expect(data).not.toBeNull();
});
