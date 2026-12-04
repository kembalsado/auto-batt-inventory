import { render } from "@react-email/render";
import { DailySummaryEmail, formatFriendlyDate } from "@/lib/email/DailySummaryEmail";

test("formatFriendlyDate renders a full weekday + month name, with no UTC-offset day shift", () => {
  // The naive `new Date("2026-01-01")` + a local-timezone formatter is the
  // classic bug here: in a negative UTC-offset timezone it renders
  // "December 31, 2025" instead. Pinning both the parse and the format to
  // UTC keeps the displayed date byte-for-byte the one that was passed in,
  // regardless of the server's local timezone.
  expect(formatFriendlyDate("2026-01-01")).toBe("Thursday, January 1, 2026");
  expect(formatFriendlyDate("2026-12-02")).toBe("Wednesday, December 2, 2026");
});

test("renders item names and IN/OUT quantities for today's activity", async () => {
  const html = await render(
    DailySummaryEmail({
      date: "2026-11-12",
      itemsWithActivity: [
        { itemId: "i1", sku: "AB-001", name: "12V Battery", unit: "pcs", qtyIn: 10, qtyOut: 2 },
      ],
      lowStockItems: [],
    })
  );

  expect(html).toContain("12V Battery");
  expect(html).toContain("AB-001");
  expect(html).toContain("10");
  expect(html).toContain("2");
});

test("renders a low-stock warning section with qty on hand and threshold", async () => {
  const html = await render(
    DailySummaryEmail({
      date: "2026-11-12",
      itemsWithActivity: [],
      lowStockItems: [
        { itemId: "i2", sku: "AB-002", name: "6V Battery", unit: "pcs", qtyOnHand: 1, threshold: 3 },
      ],
    })
  );

  expect(html).toContain("6V Battery");
  expect(html).toContain("Low stock");
  expect(html).toContain("1");
  expect(html).toContain("3");
});

test("renders the Auto Batt logo with alt text, as an absolute URL (email clients can't resolve relative paths)", async () => {
  const html = await render(
    DailySummaryEmail({ date: "2026-11-12", itemsWithActivity: [], lowStockItems: [] })
  );

  expect(html).toContain('alt="Auto Batt"');
  expect(html).toMatch(/<img[^>]+src="https:\/\/[^"]+\/logo\.png"/);
});

test("never renders cost, price, or profit figures (explicit project non-goal)", async () => {
  const html = await render(
    DailySummaryEmail({
      date: "2026-11-12",
      itemsWithActivity: [
        { itemId: "i1", sku: "AB-001", name: "12V Battery", unit: "pcs", qtyIn: 10, qtyOut: 2 },
      ],
      lowStockItems: [
        { itemId: "i2", sku: "AB-002", name: "6V Battery", unit: "pcs", qtyOnHand: 1, threshold: 3 },
      ],
    })
  );

  // "cost"/"margin" alone would false-positive on CSS like "margin-top" —
  // this template has no cost-bearing props at all (DailySummaryEmailProps
  // carries no unitCost/inventoryValue field), so the sturdier check is
  // that no currency figure or the word "profit" ever appears.
  expect(html.toLowerCase()).not.toContain("profit");
  expect(html).not.toContain("₱");
});

test("renders 'nothing to report' copy for each section when its list is empty, without throwing", async () => {
  const html = await render(
    DailySummaryEmail({ date: "2026-11-12", itemsWithActivity: [], lowStockItems: [] })
  );

  expect(html).toContain("No stock movements recorded today.");
  expect(html).toContain("No items are currently low on stock.");
});
