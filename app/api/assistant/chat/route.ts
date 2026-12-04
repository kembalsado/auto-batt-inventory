import { ToolLoopAgent, tool, convertToModelMessages, type UIMessage } from "ai";
import { groq } from "@ai-sdk/groq";
import { z } from "zod";
import { createServerClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRole } from "@/lib/permissions";
import { getSettings } from "@/lib/settings";
import {
  getLowStockItems,
  getItemStock,
  findCompatibleInStock,
  getReportTotals,
} from "@/lib/assistant-queries";

// Confirmed against the live Groq model list (GET /openai/v1/models with a
// real key) during Task 4's manual verification — llama-3.3-70b-versatile,
// the model originally picked from memory/docs, had been retired
// (model_not_found) by the time a real key was available to check. Groq's
// model catalog changes over time, so re-check
// https://console.groq.com/docs/models if this one stops working too.
const MODEL_ID = "openai/gpt-oss-20b";

const SYSTEM_PROMPT = `You are the inventory assistant for an auto battery shop. You answer questions about stock levels, car-part compatibility, and sales/purchase reports by calling the tools provided — never from your own knowledge of car compatibility or inventory figures. If a tool hasn't given you a fact, don't state it.

For findCompatibleInStock:
- "in_stock": tell the user which items are in stock. If outOfStock also has items, mention them too (useful for knowing what to reorder).
- "out_of_stock_only": say nothing currently in stock fits, but list the outOfStock items so the user knows what to reorder.
- "no_fitment_data": say there's no fitment data entered for that car yet — this is a data gap, not a confirmed non-fit. Don't imply nothing fits.
- "ambiguous": the model name matches more than one make. Ask the user a single short clarifying question naming the candidate makes — never guess which one they meant.

For getReportTotals: if the result has permitted: false, tell the user they don't have permission to see cost figures. Never state a number, and never treat the missing totals as zero.

You are read-only — you never create, edit, or delete anything in the inventory.`;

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
    instructions: SYSTEM_PROMPT,
    tools: {
      getLowStockItems: tool({
        description:
          "List every active item currently at or below its low-stock threshold.",
        inputSchema: z.object({}),
        execute: async () => getLowStockItems(supabase),
      }),
      getItemStock: tool({
        description:
          "Look up an item's current stock by name, SKU, or vehicle fitment text.",
        inputSchema: z.object({
          query: z.string().describe("Name, SKU, or vehicle text to search for"),
        }),
        execute: async ({ query }) => getItemStock(supabase, query),
      }),
      findCompatibleInStock: tool({
        description:
          "Find items whose vehicle fitment matches a customer's car. Call with whatever the customer gave you — model is required, make and year are optional.",
        inputSchema: z.object({
          model: z.string().describe("The car model, e.g. 'Vios'"),
          make: z
            .string()
            .optional()
            .describe("The car make, e.g. 'Toyota', if known"),
          year: z.number().optional().describe("The car's model year, if known"),
        }),
        execute: async ({ model, make, year }) =>
          findCompatibleInStock(supabase, { model, make, year }),
      }),
      getReportTotals: tool({
        description:
          "Get purchase and stock-out-value totals for a day, month, or year. Returns permitted:false if the caller can't see cost figures.",
        inputSchema: z.discriminatedUnion("period", [
          z.object({ period: z.literal("day"), date: z.string().describe("YYYY-MM-DD") }),
          z.object({
            period: z.literal("month"),
            year: z.number(),
            month: z.number().describe("1-12"),
          }),
          z.object({ period: z.literal("year"), year: z.number() }),
        ]),
        execute: async (params) =>
          getReportTotals(supabase, adminSupabase, role, settings, params),
      }),
    },
  });

  const result = await agent.stream({
    messages: await convertToModelMessages(messages),
  });

  return result.toUIMessageStreamResponse();
}
