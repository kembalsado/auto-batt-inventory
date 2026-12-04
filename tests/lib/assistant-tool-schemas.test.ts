import {
  itemStockInputSchema,
  findCompatibleInputSchema,
  reportTotalsInputSchema,
} from "@/lib/assistant-tool-schemas";

test("itemStockInputSchema rejects an empty query", () => {
  expect(itemStockInputSchema.safeParse({ query: "" }).success).toBe(false);
});

test("itemStockInputSchema accepts a real query", () => {
  expect(itemStockInputSchema.safeParse({ query: "Vios" }).success).toBe(true);
});

test("findCompatibleInputSchema rejects an empty model", () => {
  expect(findCompatibleInputSchema.safeParse({ model: "" }).success).toBe(false);
});

test("findCompatibleInputSchema accepts a model-only query", () => {
  expect(findCompatibleInputSchema.safeParse({ model: "Vios" }).success).toBe(true);
});

test("reportTotalsInputSchema rejects a malformed date", () => {
  expect(
    reportTotalsInputSchema.safeParse({ period: "day", date: "October 2026" }).success
  ).toBe(false);
});

test("reportTotalsInputSchema accepts a well-formed date", () => {
  expect(
    reportTotalsInputSchema.safeParse({ period: "day", date: "2026-12-05" }).success
  ).toBe(true);
});

test("reportTotalsInputSchema rejects an out-of-range month", () => {
  expect(
    reportTotalsInputSchema.safeParse({ period: "month", year: 2026, month: 13 }).success
  ).toBe(false);
});
