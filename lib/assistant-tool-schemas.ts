import { z } from "zod";

/**
 * Input schemas for the inventory assistant's tools
 * (app/api/assistant/chat/route.ts). Kept in their own module so they're
 * directly testable without importing a Route Handler, and so the model
 * can't send a request that reaches `lib/assistant-queries.ts` with an
 * empty-string query (which would match/return everything) or a
 * malformed date (which would reach PostgREST as a raw string and
 * surface as a leaked internal error).
 */

export const itemStockInputSchema = z.object({
  query: z.string().min(1).describe("Name, SKU, or vehicle text to search for"),
});

export const findCompatibleInputSchema = z.object({
  model: z.string().min(1).describe("The car model, e.g. 'Vios'"),
  make: z.string().min(1).optional().describe("The car make, e.g. 'Toyota', if known"),
  year: z.number().int().optional().describe("The car's model year, if known"),
});

export const reportTotalsInputSchema = z.discriminatedUnion("period", [
  z.object({
    period: z.literal("day"),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD"),
  }),
  z.object({
    period: z.literal("month"),
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12),
  }),
  z.object({
    period: z.literal("year"),
    year: z.number().int().min(2000).max(2100),
  }),
]);
