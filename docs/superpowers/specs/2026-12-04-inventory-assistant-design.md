# Inventory assistant chatbot — design

## Intent and the why

Karl currently has to navigate to the Reports page or the Stock List to
answer questions like "what's running low" or "how much did we spend in
October." The motivating case is more specific: when a customer asks
what battery (or other part) fits their car, Karl wants to type the
car into a chat box and get back what's actually in stock for it,
instead of manually cross-referencing the Stock List against each
item's vehicle fitment tags. The goal is a chat-based assistant,
reachable from anywhere in the dashboard, that answers these questions
by querying the real inventory data — never by guessing.

## Goals

- A chat icon in the dashboard header, open to both the owner and
  assistant roles, opening a drawer/panel with a streaming chat.
- Answers low-stock questions ("what's running low right now").
- Answers report questions (purchases / stock-out value, for a day,
  month, or year), respecting the same cost-visibility rule the
  Reports page already enforces (`canSeeCost`,
  `lib/permissions.ts`) — an assistant account without
  `show_cost_to_assistant` gets a clear "you don't have permission to
  see cost figures" answer, never a number, never a silent zero.
- Answers "what can I recommend for this car" by matching the
  customer's described make/model/year against `item_fitments` rows
  for items currently in stock.
- When nothing in stock matches a described car, the assistant
  distinguishes three cases rather than giving one flat "no":
  1. In-stock matches exist → list them.
  2. No in-stock matches, but out-of-stock items do fit → say so, so
     Karl knows what to reorder.
  3. No fitment rows exist at all for that make/model → say this is a
     data gap ("we don't have fitment info entered for that"), not a
     confirmed non-fit.
- Every answer involving real numbers or compatibility claims comes
  from an actual query against current data — never invented by the
  model.

## Non-goals

- Persisting conversations. Each chat is in-memory for the browser
  session only; nothing is written to the database. (Revisit if Karl
  later wants a history of what was asked.)
- Any write action. The assistant only reads — it never creates,
  edits, or voids anything.
- Cross-model "this also fits other cars" suggestions beyond what
  `item_fitments` rows actually say. There's no battery
  group-size/spec column on `items` today, so there's no data to base
  that kind of inference on — out of scope until that data exists.
- The separate global-search-bar idea discussed earlier. That's a
  different feature (quick lookup/filter while browsing); this is a
  conversational Q&A assistant.

## Anti-goals

- Inventing a compatibility claim or a number not backed by a real
  query. A wrong battery recommendation gets said out loud to a real
  customer; a wrong total undermines trust in Karl's own reports.
- Leaking cost figures to an assistant-role account through chat when
  the rest of the app would have hidden them.

## Constraints

- Every tool call runs with the request's own authenticated Supabase
  client (the same session-aware pattern `lib/reports.ts` and
  `lib/stock-list.ts` already use), so RLS and `canSeeCost` apply
  exactly as they do everywhere else — the chat route is not a new
  back door around existing permissions.
- `item_fitments` (`supabase/migrations/0022_item_fitments.sql`,
  `0029_item_fitments_year_to_present.sql`) is the only source of
  compatibility data: `make_id` (FK to `car_makes`), `model` (free
  text), `variant`, `year_from`/`year_to`/`year_to_present`. A car
  query has to resolve against this shape — fuzzy-matching free text
  the customer says against `make_id` + `model`, and range-checking
  the year including the open-ended `year_to_present` case.

## Approaches considered

Already discussed with Karl and decided: a **tool-calling agent**
(the model calls scoped, read-only tools that wrap existing data
functions, then answers from the real rows returned) over (a) dumping
the full dataset into the prompt as context, which doesn't scale and
still needs cost-filtering before the model ever sees it, and (b)
letting the model generate its own queries (text-to-SQL), which has no
safety rails around the cost-visibility rule. Tool-calling also means
every answer is traceable to a real function call, which matters most
for the car-recommendation case.

## Decided (from the conversation)

- Scope: whole-inventory assistant (low stock + reports + car-fitment
  recommendations), not reports-only.
- No-match behavior for car recommendations: the three-case answer
  above (in-stock match / out-of-stock-only match / no fitment data at
  all).
- Available to both roles; cost hidden from assistant accounts the
  same way the rest of the app hides it.
- No conversation persistence.
- Partial car descriptions (e.g. just a model, no make) are handled
  best-effort: the tool searches on whatever it's given, and the agent
  only asks a clarifying follow-up when that search is genuinely
  ambiguous (the model name matches fitment rows under more than one
  make) — not as a default first step before every search.

## Chosen design

### Provider and model

**Changed after initial design**: this has to be $0, full stop — no
Vercel AI Gateway, since Gateway billing is per-token (fractions of a
cent, but not zero). Instead: Vercel AI SDK with `@ai-sdk/groq`,
calling Groq's own API directly on its free tier (rate-limited, no
card on file). The tradeoff versus the Gateway is losing easy
provider-switching/fallback later — acceptable for a small internal
tool with a hard no-budget constraint. Needs a `GROQ_API_KEY` env var
(a free Groq account, no billing). Exact model id is picked from
Groq's current free-tier model list at build time (not decided here;
don't hardcode one from memory) — it has to support both tool-calling
and streaming, which rules out some of Groq's smaller/specialty
models.

### Server: the agent route

A new route, e.g. `app/api/assistant/chat/route.ts`, running an AI SDK
agent (its current tool-loop agent abstraction) with a fixed system
prompt and a small, fixed set of read-only tools. The system prompt
tells the model: only answer from tool results, never from its own
knowledge of car compatibility or inventory figures; use the
three-case framing for no-match recommendations; and when
`findCompatibleInStock` comes back ambiguous, ask the one-line
clarifying question it needs rather than picking a make itself.

**Tools** (thin wrappers over existing `lib/` functions — no new
business logic duplicated, just new entry points into it):

1. **`getLowStockItems()`** — wraps the existing stock-list query
   (`lib/stock-list.ts`), filtered to `isLowStock`. Quantity isn't
   cost-gated today (`StockListRow.qtyOnHand` is visible to both
   roles), so this tool needs no permission check beyond the normal
   session.
2. **`findCompatibleInStock({ make?, model?, year? })`** — new
   function, likely in `lib/item-fitments.ts` alongside the existing
   fitment queries. `make` and `year` are optional — the agent calls
   this with whatever the customer actually gave, including
   model-only. Resolves `make` against `car_makes` (case-insensitive)
   when given; matches `model` against each fitment's `model` text;
   checks `year` against `year_from`..`year_to`/`year_to_present` when
   given. Joins to current `qtyOnHand` (same source as the stock
   list). Returns one of:
   - **ambiguous** — a model-only (or otherwise under-specified) query
     matched fitment rows under more than one distinct make: returns
     the candidate makes so the agent asks a one-line clarifying
     question instead of guessing which one the customer meant.
   - one of the three unambiguous cases from the Goals above: in-stock
     matches, out-of-stock-only matches, or no fitment rows at all for
     what was given.
3. **`getItemStock({ query })`** — look up one item by name, SKU, or
   fitment text; return its quantity and basic info, for "do we have
   X" questions outside the car-recommendation flow.
4. **`getReportTotals({ period, date|year|month })`** — wraps
   `getDailyReport`/`getMonthlyReport`/`getAnnualReport`
   (`lib/reports.ts`). Checks `canSeeCost` first using the caller's
   resolved role and settings; if the caller can't see cost, returns an
   explicit "not permitted" result rather than numbers, mirroring the
   Reports page's own behavior
   (`app/(dashboard)/reports/page.tsx`) rather than returning zeros.

### Client

A chat icon in `app/(dashboard)/layout.tsx`'s header, opening a
slide-over/drawer panel built on the AI SDK's chat hook, streaming
responses. Visible to both roles; no separate owner-only gating at the
UI level since the gating that matters (cost figures) already happens
inside the `getReportTotals` tool itself.

## What's left to the builder

- Exact UI placement/styling of the chat trigger icon and drawer
  panel.
- Exact system prompt wording for the three-case recommendation
  framing and the "never invent, only report tool results" rule.
- Exact Groq/Gateway model id, picked from the live model list at
  build time.
- Make/model fuzzy-matching approach for `findCompatibleInStock`
  (e.g. `ilike` vs. a trigram similarity) — whatever is simplest that
  tolerates a customer saying "Vios" vs. a stored "Toyota Vios."
- Whether `findCompatibleInStock` needs its own bulk/pagination
  handling at `lib/reports.ts`'s scale (`fetchAllPages`/
  `fetchAllForIds`) — likely yes for consistency, but the data volumes
  involved (one car's worth of fitment rows) are much smaller than a
  report's full date range, so confirm it's actually needed before
  copying that machinery over.
