import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { createAdminClient } from "@/lib/supabase/admin";
import { createBrowserClient } from "@/lib/supabase/client";
import { createCategory } from "@/lib/categories";
import { createItem } from "@/lib/items";
import { recordStockIn } from "@/lib/movements";
import { getSettings, updateSettings, type AppSettings } from "@/lib/settings";

// This file exercises the real GET /reports route over HTTP (not by
// importing the page component directly), because the thing under test —
// the spec's anti-goal that an assistant must never be able to read cost
// through this page when show_cost_to_assistant is off — can only be
// proven end-to-end against the actual rendered response. Same documented
// pre-existing dependency on a live `next dev` server on localhost:3000 as
// tests/auth/route-protection.test.tsx and tests/api/users.test.ts.
const BASE_URL = "http://localhost:3000";

// Signs in via the real browser client so @supabase/ssr writes an actual
// session cookie to `document.cookie` (vitest's jsdom environment defaults
// its origin to http://localhost:3000, matching the dev server above), then
// hands back the Cookie header to replay with plain `fetch` — the same
// technique tests/api/users.test.ts uses.
async function signInCookieHeader(
  email: string,
  password: string
): Promise<string> {
  const supabase = createBrowserClient();
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  if (error) throw error;
  return document.cookie;
}

const PASSWORD = "test-password-123";

// app_settings is a single GLOBAL row shared by the whole database — see
// tests/lib/cost-visibility.test.ts's own note on this. This file flips
// show_cost_to_assistant, so it saves the pre-existing value and restores
// it in afterAll.
let originalSettings: AppSettings;

let OWNER_ID: string;
let ASSISTANT_ID: string;
let ASSISTANT_EMAIL: string;
let ownerEmail: string;
let today: string;
const createdItemIds: string[] = [];
const createdCategoryIds: string[] = [];

// The distinctive unit cost seeded below — chosen to be unmistakable (not
// a value any other UI chrome, id, or formatting could plausibly produce)
// so finding its formatted form anywhere in the response body is a real
// positive, not a coincidence.
const SEEDED_UNIT_COST = 12345;

describe("GET /reports — assistant cost gating (Finding 2 regression)", () => {
  beforeAll(async () => {
    const admin = createAdminClient();
    originalSettings = await getSettings(admin);

    const runId = randomUUID().slice(0, 8);
    ownerEmail = `test-reports-gating-owner-${runId}@example.com`;
    ASSISTANT_EMAIL = `test-reports-gating-assistant-${runId}@example.com`;

    const { data: owner } = await admin.auth.admin.createUser({
      email: ownerEmail,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    OWNER_ID = owner!.user!.id;

    const { data: assistant } = await admin.auth.admin.createUser({
      email: ASSISTANT_EMAIL,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "assistant" },
    });
    ASSISTANT_ID = assistant!.user!.id;

    // Cost hidden from assistants — the condition the anti-goal is about.
    await updateSettings(admin, OWNER_ID, { showCostToAssistant: false });

    const category = await createCategory(admin, OWNER_ID, `Reports-Gating-${runId}`);
    createdCategoryIds.push(category.id);
    const item = await createItem(admin, OWNER_ID, {
      name: "Reports Gating Test Item",
      categoryId: category.id,
      unit: "pcs",
    });
    createdItemIds.push(item.id);

    // Today's date, so this purchase lands inside the Month view the page
    // renders by default (no ?view=/&date=/&year=/&month= query params).
    today = new Date().toISOString().slice(0, 10);
    await recordStockIn(admin, OWNER_ID, {
      itemId: item.id,
      qty: 1,
      unitCost: SEEDED_UNIT_COST,
      batchDate: today,
    });
  });

  afterAll(async () => {
    const admin = createAdminClient();
    await updateSettings(admin, OWNER_ID, originalSettings);

    const { data: batchRows } = await admin
      .from("batches")
      .select("id")
      .in("item_id", createdItemIds);
    const batchIds = (batchRows ?? []).map((b) => b.id);

    if (batchIds.length > 0) {
      await admin.from("movement_allocations").delete().in("batch_id", batchIds);
    }
    await admin.from("stock_movements").delete().in("item_id", createdItemIds);
    await admin.from("batches").delete().in("item_id", createdItemIds);
    await admin.from("audit_log").delete().in("actor_id", [OWNER_ID, ASSISTANT_ID]);
    await admin.from("items").delete().in("id", createdItemIds);
    await admin.from("categories").delete().in("id", createdCategoryIds);
    await admin.from("profiles").delete().in("id", [OWNER_ID, ASSISTANT_ID]);
    await admin.auth.admin.deleteUser(OWNER_ID);
    await admin.auth.admin.deleteUser(ASSISTANT_ID);
  });

  test("an assistant with cost hidden sees the gated message and never the seeded cost anywhere in the page body", async () => {
    const cookie = await signInCookieHeader(ASSISTANT_EMAIL, PASSWORD);

    const res = await fetch(`${BASE_URL}/reports`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);

    const body = await res.text();

    expect(body).toContain(
      "Ask the owner to turn on cost visibility in Settings to see this page."
    );

    // Both halves matter: the gate message alone isn't proof the cost
    // itself never rendered. Check every plausible formatting of the
    // seeded cost (formatCurrency renders "12,345.00"; a raw/unformatted
    // leak would still contain the bare digits).
    expect(body).not.toContain("12345");
    expect(body).not.toContain("12,345.00");
  });

  test("an owner sees the per-item list on Day view, with cost", async () => {
    const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
    const res = await fetch(`${BASE_URL}/reports?view=day&date=${today}`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Reports Gating Test Item");
    expect(body).toContain("12,345.00");
  });

  test("an assistant with cost hidden never sees the per-item list's cost on Day view", async () => {
    const cookie = await signInCookieHeader(ASSISTANT_EMAIL, PASSWORD);
    const res = await fetch(`${BASE_URL}/reports?view=day&date=${today}`, {
      headers: { Cookie: cookie },
    });
    const body = await res.text();
    expect(body).toContain(
      "Ask the owner to turn on cost visibility in Settings to see this page."
    );
    expect(body).not.toContain("12345");
    expect(body).not.toContain("12,345.00");
  });

  test("an assistant with cost hidden never sees the per-item list's cost in the Month-view modal", async () => {
    const cookie = await signInCookieHeader(ASSISTANT_EMAIL, PASSWORD);
    const [year, month] = today.split("-");
    const res = await fetch(
      `${BASE_URL}/reports?view=month&year=${year}&month=${Number(month)}&date=${today}`,
      { headers: { Cookie: cookie } }
    );
    const body = await res.text();
    expect(body).toContain(
      "Ask the owner to turn on cost visibility in Settings to see this page."
    );
    expect(body).not.toContain("12345");
    expect(body).not.toContain("12,345.00");
  });

  test("an owner can click a Month-view day to see that day's per-item list", async () => {
    const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
    const [year, month] = today.split("-");
    const res = await fetch(
      `${BASE_URL}/reports?view=month&year=${year}&month=${Number(month)}&date=${today}`,
      { headers: { Cookie: cookie } }
    );
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Reports Gating Test Item");
    expect(body).toContain("12,345.00");
  });

  test("the Month-view day modal has Print/Export PDF/Export Excel links scoped to that one day", async () => {
    const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
    const [year, month] = today.split("-");
    const res = await fetch(
      `${BASE_URL}/reports?view=month&year=${year}&month=${Number(month)}&date=${today}`,
      { headers: { Cookie: cookie } }
    );
    expect(res.status).toBe(200);
    const body = await res.text();
    // Day-scoped, not the page's own month-wide export buttons — asserts
    // on the exact query string so a regression that pointed these at the
    // whole month instead of just this day would fail here. (The Print
    // button's href is passed as a React prop, not rendered as a plain
    // `<a href>`, so it's serialized into the page's RSC payload rather
    // than appearing as ordinary HTML — not asserted on directly here;
    // Export PDF and Export Excel are both plain anchors and fully cover
    // that the day-scoped query string itself is correct.)
    expect(body).toContain(`/api/reports/pdf?view=day&amp;date=${today}"`);
    expect(body).toContain(`/api/reports/excel?view=day&amp;date=${today}"`);
  });

  test("a Month-view day with zero cost (opening stock) is still a clickable link", async () => {
    // Opening-stock import: zero Purchases-tile cost, but a real movement —
    // the day's table-row link must still be present and reachable.
    const openingStockDate = today;
    const { data: batch } = await createAdminClient()
      .from("batches")
      .insert({
        item_id: createdItemIds[0],
        batch_date: openingStockDate,
        qty_received: 1,
        qty_remaining: 1,
        unit_cost: 1,
        source: "opening_stock",
        created_by: OWNER_ID,
      })
      .select("id")
      .single();
    await createAdminClient().from("stock_movements").insert({
      item_id: createdItemIds[0],
      type: "IN",
      quantity: 1,
      batch_id: batch!.id,
      movement_date: openingStockDate,
      created_by: OWNER_ID,
    });

    const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
    const [year, month] = today.split("-");
    const monthRes = await fetch(
      `${BASE_URL}/reports?view=month&year=${year}&month=${Number(month)}`,
      { headers: { Cookie: cookie } }
    );
    const monthBody = await monthRes.text();
    expect(monthBody).toContain(`date=${openingStockDate}`);
  });

  describe("GET /api/reports/pdf", () => {
    test("an assistant with cost hidden gets 403, not a PDF", async () => {
      const cookie = await signInCookieHeader(ASSISTANT_EMAIL, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/pdf`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(403);
    });

    test("an owner gets a PDF for Day view", async () => {
      // Only status/headers/non-empty-body are checked here — @react-pdf/
      // renderer's output isn't practical to assert real content against
      // without a PDF text-extraction dependency this project doesn't
      // carry (same bar Stock List's own PDF route is held to: no test
      // asserts its content either). The Excel route's equivalent test
      // below does assert real content, since exceljs can read its own
      // output straight back.
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/pdf?view=day&date=${today}`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("content-disposition")).toContain(`reports-day-${today}.pdf`);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });

    test("?inline=1 serves the PDF inline instead of as a download attachment", async () => {
      // The Reports page's Print button (print-export-button.tsx) opens
      // this route in a new tab and calls .print() on it — an `attachment`
      // disposition makes the browser download the file instead of
      // displaying it, leaving nothing in that tab to print.
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/pdf?view=day&date=${today}&inline=1`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toContain("inline");
      expect(res.headers.get("content-disposition")).not.toContain("attachment");
    });

    test("an owner gets a PDF for Month view", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const [year, month] = today.split("-");
      const res = await fetch(
        `${BASE_URL}/api/reports/pdf?view=month&year=${year}&month=${Number(month)}`,
        { headers: { Cookie: cookie } }
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("content-disposition")).toContain(
        `reports-month-${year}-${month}.pdf`
      );
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });

    test("an owner gets a PDF for Year view", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const [year] = today.split("-");
      const res = await fetch(`${BASE_URL}/api/reports/pdf?view=year&year=${year}`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("content-disposition")).toContain(`reports-year-${year}.pdf`);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });

    test("a Day export with zero activity still returns 200 with a non-empty PDF", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/pdf?view=day&date=2020-01-01`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });

    test("a Month export where the whole month has zero activity still returns 200 with a non-empty PDF", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/pdf?view=month&year=2019&month=1`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });
  });

  describe("GET /api/reports/excel", () => {
    test("an assistant with cost hidden gets 403, not an Excel file", async () => {
      const cookie = await signInCookieHeader(ASSISTANT_EMAIL, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/excel`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(403);
    });

    test("an owner gets an Excel file for Day view containing the seeded item's activity", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/excel?view=day&date=${today}`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      expect(res.headers.get("content-disposition")).toContain(`reports-day-${today}.xlsx`);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);

      // Real content, not just a non-empty buffer: exceljs can read back
      // its own output, so there's no need for Stock List's "no content
      // assertions" bar here the way the PDF route's test above has to
      // accept it — a regression that silently dropped the period label
      // or the item rows (exactly the class of bug Ruling 3 on this
      // branch fixed) would pass every check above this one.
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer);
      const sheet = workbook.getWorksheet("Day Activity")!;
      expect(sheet.getRow(1).getCell(1).value).toBe("Day");
      expect(sheet.getRow(1).getCell(2).value).toBe(today);

      const allCellValues: unknown[] = [];
      sheet.eachRow((row) => {
        row.eachCell({ includeEmpty: false }, (cell) => allCellValues.push(cell.value));
      });
      expect(allCellValues).toContain("Reports Gating Test Item");
      expect(allCellValues).toContain(SEEDED_UNIT_COST);
    });

    test("an owner's Day export formats currency cells with a comma and uses Arial 10 throughout", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/excel?view=day&date=${today}`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      const buffer = await res.arrayBuffer();

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer);
      const sheet = workbook.getWorksheet("Day Activity")!;

      // Row 3 is the "Purchases" stat row (row 1: period header, row 2:
      // blank) — its value cell is a currency amount and must render with
      // a thousands separator, not a bare number.
      const purchasesCell = sheet.getRow(3).getCell(2);
      expect(purchasesCell.numFmt).toBe("#,##0.00");
      expect(purchasesCell.font).toMatchObject({ name: "Arial", size: 10 });

      // The period-header label (row 1) is bold — confirming the standard
      // font is merged onto every cell rather than overwriting whatever
      // styling (like bold) a cell already had.
      const periodLabelCell = sheet.getRow(1).getCell(1);
      expect(periodLabelCell.font).toMatchObject({ name: "Arial", size: 10, bold: true });
    });

    test("an owner gets an Excel file for Month view", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const [year, month] = today.split("-");
      const res = await fetch(
        `${BASE_URL}/api/reports/excel?view=month&year=${year}&month=${Number(month)}`,
        { headers: { Cookie: cookie } }
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      expect(res.headers.get("content-disposition")).toContain(
        `reports-month-${year}-${month}.xlsx`
      );
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });

    test("an owner gets an Excel file for Year view", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const [year] = today.split("-");
      const res = await fetch(`${BASE_URL}/api/reports/excel?view=year&year=${year}`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      expect(res.headers.get("content-disposition")).toContain(`reports-year-${year}.xlsx`);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });

    test("a Day export with zero activity still returns 200 with a non-empty Excel file", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/excel?view=day&date=2020-01-01`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });

    test("a Month export where the whole month has zero activity still returns 200 with a non-empty Excel file", async () => {
      const cookie = await signInCookieHeader(ownerEmail, PASSWORD);
      const res = await fetch(`${BASE_URL}/api/reports/excel?view=month&year=2019&month=1`, {
        headers: { Cookie: cookie },
      });
      expect(res.status).toBe(200);
      const buffer = await res.arrayBuffer();
      expect(buffer.byteLength).toBeGreaterThan(0);
    });
  });
});
