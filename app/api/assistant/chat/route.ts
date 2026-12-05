import { ToolLoopAgent, tool, convertToModelMessages, type UIMessage } from "ai";
import { groq } from "@ai-sdk/groq";
import { z } from "zod";
import { createServerClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRole, canSeeCost } from "@/lib/permissions";
import { getSettings } from "@/lib/settings";
import { manilaToday } from "@/lib/date";
import { buildSystemPrompt } from "@/lib/assistant-system-prompt";
import {
  itemStockInputSchema,
  findCompatibleInputSchema,
  reportTotalsInputSchema,
} from "@/lib/assistant-tool-schemas";
import {
  getLowStockItems,
  getItemStock,
  findCompatibleInStock,
  getReportTotals,
  getStockMovementTotals,
  getItemActivityForPeriod,
} from "@/lib/assistant-queries";

// Confirmed against the live Groq model list (GET /openai/v1/models with a
// real key) during Task 4's manual verification — llama-3.3-70b-versatile,
// the model originally picked from memory/docs, had been retired
// (model_not_found) by the time a real key was available to check. Groq's
// model catalog changes over time, so re-check
// https://console.groq.com/docs/models if this one stops working too.
const MODEL_ID = "openai/gpt-oss-20b";

/**
 * Wraps a tool's query so a thrown Supabase/PostgREST error (table names,
 * RLS messages, column hints) never reaches the model or the client as
 * raw text — per the AI SDK's own warning (node_modules/ai/docs/
 * 04-ai-sdk-ui/03-chatbot-tool-usage.mdx, "Errors"): an uncaught tool
 * error's text is sent to both. Logs the real error server-side, throws
 * a safe one in its place.
 */
async function safely<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    console.error(error);
    throw new Error("Couldn't read inventory data right now.");
  }
}

export async function POST(req: Request) {
  const { messages }: { messages: UIMessage[] } = await req.json();

  const supabase = await createServerClient();
  const adminSupabase = createAdminClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const profile = user
    ? (
        await supabase.from("profiles").select("role").eq("id", user.id).single()
      ).data
    : null;
  const role = getRole(profile);
  const settings = await getSettings(supabase);

  const agent = new ToolLoopAgent({
    model: groq(MODEL_ID),
    instructions: buildSystemPrompt(manilaToday(), role, canSeeCost(role, settings)),
    tools: {
      getLowStockItems: tool({
        description:
          "List every active item currently at or below its low-stock threshold.",
        inputSchema: z.object({}),
        execute: async () => safely(() => getLowStockItems(supabase)),
      }),
      getItemStock: tool({
        description:
          "Look up an item's current stock by name, SKU, or vehicle fitment text.",
        inputSchema: itemStockInputSchema,
        execute: async ({ query }) => safely(() => getItemStock(supabase, query)),
      }),
      findCompatibleInStock: tool({
        description:
          "Find items whose vehicle fitment matches a customer's car. Call with whatever the customer gave you — model is required, make and year are optional.",
        inputSchema: findCompatibleInputSchema,
        execute: async ({ model, make, year }) =>
          safely(() => findCompatibleInStock(supabase, { model, make, year })),
      }),
      getReportTotals: tool({
        description:
          "Get purchase and stock-out-value totals for a day, month, or year. Returns permitted:false if the caller can't see cost figures.",
        inputSchema: reportTotalsInputSchema,
        execute: async (params) =>
          safely(() => getReportTotals(supabase, adminSupabase, role, settings, params)),
      }),
      getStockMovementTotals: tool({
        description:
          "Get shop-wide stock-in vs. stock-out unit quantity totals (qtyIn, qtyOut — not cost) for a day, month, or year. Use this for questions about how many units moved, or a ratio/percentage between in and out — compute the ratio yourself from the two numbers. Visible to every caller regardless of role.",
        inputSchema: reportTotalsInputSchema,
        execute: async (params) => safely(() => getStockMovementTotals(supabase, params)),
      }),
      getItemActivityForPeriod: tool({
        description:
          "List every item that had any stock movement in a day, month, or year, with that item's own qtyIn/qtyOut for the period. Use this for 'which items moved' / 'list of items' questions. Each item also has costIn/costOut, but only when the caller can see cost figures — those keys are simply absent otherwise.",
        inputSchema: reportTotalsInputSchema,
        execute: async (params) =>
          safely(() => getItemActivityForPeriod(supabase, adminSupabase, role, settings, params)),
      }),
    },
  });

  const result = await agent.stream({
    messages: await convertToModelMessages(messages),
  });

  return result.toUIMessageStreamResponse();
}
