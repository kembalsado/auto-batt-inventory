# Inventory assistant chatbot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A chat assistant, reachable from a header icon on every dashboard page, that answers low-stock, report-total, and customer-car-compatibility questions by calling real read-only queries against the existing inventory data — never by inventing a number or a compatibility claim.

**Architecture:** A tool-calling AI SDK agent (direct Groq API, free tier — no Vercel AI Gateway) runs server-side in a new route handler. It has four tools, each a thin wrapper over a new query function that reuses this codebase's existing data-access functions (`lib/stock-list.ts`, `lib/item-fitments.ts`, `lib/reports.ts`) and respects the same session-scoped Supabase client / `canSeeCost` role gating every other page already uses. A client component renders the trigger icon and a streaming chat panel.

**Tech Stack:** Next.js 16 App Router, Supabase (`@supabase/ssr`), Vercel AI SDK (`ai`, `@ai-sdk/groq`, `@ai-sdk/react` — none installed yet), React 19, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-04-inventory-assistant-design.md`

## Global Constraints

- No Vercel AI Gateway — direct Groq API only (`@ai-sdk/groq`, `GROQ_API_KEY` env var), because this must cost exactly $0.
- Every tool runs with the request's own authenticated Supabase client (`createServerClient()`, `lib/supabase/server.ts`) for anything cost-gated, plus the service-role client (`createAdminClient()`, `lib/supabase/admin.ts`) only where an existing function already requires it (`getStockOutValueByDate`'s `movement_allocations` read) — same pattern as `app/api/stock-list/excel/route.ts`.
- Cost figures (`getReportTotals`) are gated by `canSeeCost(role, settings)` (`lib/permissions.ts`) exactly as the Reports page already gates them: not permitted → an explicit "not permitted" result, never a number, never a silent zero.
- No conversation persistence — nothing written to the database by this feature.
- No write actions anywhere in this feature — every tool is read-only.
- Available to both roles (owner and assistant); no owner-only route gating for the chat route or UI.
- Car-compatibility matching only ever uses `item_fitments` data (make/model/year) — never invents a compatibility claim beyond what a fitment row says.
- Never hardcode an AI SDK or `@ai-sdk/groq` API shape from memory — read `node_modules/ai/docs/` and `node_modules/@ai-sdk/groq/docs/` (once installed) before writing code against them, per this project's ai-sdk skill.

## Review Focus

- An assistant-role account with cost visibility off asks a report-total question → must get an explicit "not permitted" answer, never a number or a zero. (Task 3)
- A customer's car has a make that isn't in `car_makes` at all (typo or genuinely unentered) → must resolve to the same "no fitment data" case a real make with no fitments gets, not throw or crash. (Task 2)
- A fitment with `year_to_present = true` and no explicit `year_to` must match any year at or after `year_from`, not fail the match because `year_to` is null. (Task 2)
- A model-only query whose model text matches fitments under exactly one make must answer directly — must NOT ask a clarifying question just because make wasn't given. (Task 2)
- An item with `low_stock_threshold` left null must fall back to the global default threshold for the low-stock check, the same way the Stock List page already does — a reimplementation that skips the fallback would silently under- or over-report low stock. (Task 1)

---

## File Structure

- **Create** `lib/assistant-queries.ts` — the four read-only query functions backing the assistant's tools (`getLowStockItems`, `getItemStock`, `findCompatibleInStock`, `getReportTotals`). Grouped in one file because they share no code with each other but all exist for exactly this one feature, read-only, and are the thing every later task calls.
- **Create** `app/api/assistant/chat/route.ts` — the POST route: resolves the caller's session/role/settings, defines the four AI SDK tools (each a thin shim calling a `lib/assistant-queries.ts` function with the already-resolved clients/role/settings baked in), runs the Groq-backed tool-calling agent, streams the response.
- **Create** `components/assistant-chat.tsx` — client component: a header trigger icon + slide-over panel wrapping the AI SDK chat hook, pointed at `/api/assistant/chat`.
- **Modify** `app/(dashboard)/layout.tsx` — render `<AssistantChat />` once, inside the shared dashboard shell, so it's present on every authenticated page.
- **Modify** `package.json` — add `ai`, `@ai-sdk/groq`, `@ai-sdk/react` (and `zod`, currently only a transitive dependency, as a direct one if the installed AI SDK's tool-schema API needs it — confirm from the bundled docs in Task 4, don't assume).

---

### Task 1: Low-stock and item-lookup queries

**Files:**
- Create: `lib/assistant-queries.ts`
- Test: `tests/lib/assistant-queries.test.ts`

**Interfaces:**
- Consumes: `buildStockListRows(supabase, viewerRole, options?)` → `StockListRow[]` (`lib/stock-list.ts`); `isLowStockQty` is already applied inside `buildStockListRows` via `row.isLowStock` — don't reimplement the threshold fallback, read `row.isLowStock` directly.
- Produces (used by Task 4):
  ```ts
  export interface AssistantStockItem {
    itemId: string;
    sku: string;
    name: string;
    qtyOnHand: number;
    unit: string;
    vehicle: string;
  }
  export async function getLowStockItems(supabase: SupabaseClient): Promise<AssistantStockItem[]>
  export async function getItemStock(supabase: SupabaseClient, query: string): Promise<AssistantStockItem[]>
  ```
  Both call `buildStockListRows(supabase, "assistant")` internally — always `"assistant"` regardless of the real caller's role, so these two tools structurally cannot return cost fields even if `StockListRow` grows one later; map each row to `AssistantStockItem` (`id`→`itemId`), dropping any cost fields.

- [ ] **Step 1: Write the failing tests**

Seed data the same way `tests/lib/reports.test.ts` does: `createAdminClient()` to seed items/categories/batches, a real signed-in client (the project's existing anon-client test helper, e.g. `createClient`/`createBrowserClient`) for the `supabase` argument. Give one seeded item `low_stock_threshold: 5` and qty 3 (below its own threshold); a second item `low_stock_threshold: null` and qty below `getSettings(...).defaultLowStockThreshold` (below the fallback); a third item qty comfortably above either threshold.

```ts
test("returns only items at or below their own low-stock threshold", async () => {
  const result = await getLowStockItems(ownerClient);
  expect(result.map((r) => r.itemId)).toContain(lowThresholdItemId);
  expect(result.map((r) => r.itemId)).not.toContain(aboveThresholdItemId);
});

test("falls back to the global default threshold when the item has none set", async () => {
  const result = await getLowStockItems(ownerClient);
  expect(result.map((r) => r.itemId)).toContain(nullThresholdItemId);
});

test("matches by SKU, case-insensitively", async () => {
  const result = await getItemStock(ownerClient, seededSku.toLowerCase());
  expect(result.map((r) => r.itemId)).toContain(seededItemId);
});

test("matches by name substring", async () => {
  const result = await getItemStock(ownerClient, seededName.slice(0, 4));
  expect(result.map((r) => r.itemId)).toContain(seededItemId);
});

test("matches by fitment/vehicle text", async () => {
  const result = await getItemStock(ownerClient, "Vios");
  expect(result.map((r) => r.itemId)).toContain(fittedItemId);
});

test("returns an empty array when nothing matches", async () => {
  const result = await getItemStock(ownerClient, "no-such-item-xyz");
  expect(result).toEqual([]);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/lib/assistant-queries.test.ts`
Expected: FAIL — `getLowStockItems`/`getItemStock` not defined.

- [ ] **Step 3: Implement `getLowStockItems` and `getItemStock` in `lib/assistant-queries.ts`**

`getLowStockItems`: call `buildStockListRows`, filter to `row.isLowStock`, map to `AssistantStockItem`.
`getItemStock`: call `buildStockListRows`, filter to rows where `query` (lowercased) is a substring of `row.sku`, `row.name`, or `row.vehicleSearchText` (lowercased), map matches to `AssistantStockItem`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/lib/assistant-queries.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/assistant-queries.ts tests/lib/assistant-queries.test.ts
git commit -m "feat: add low-stock and item-lookup queries for the inventory assistant"
```

---

### Task 2: Car-fitment compatibility query

**Files:**
- Modify: `lib/assistant-queries.ts`
- Modify: `tests/lib/assistant-queries.test.ts`

**Interfaces:**
- Consumes: `listFitmentsForItems(supabase, itemIds)` → `Map<string, ItemFitment[]>` (`lib/item-fitments.ts`, fields: `makeId`, `makeName`, `model`, `yearFrom`, `yearTo`, `yearToPresent`); `buildStockListRows(supabase, "assistant")` → `StockListRow[]` for `qtyOnHand` per item, same as Task 1.
- Produces (used by Task 4):
  ```ts
  export interface CompatibleItem {
    itemId: string;
    sku: string;
    name: string;
    qtyOnHand: number;
    unit: string;
  }
  export type FindCompatibleResult =
    | { status: "in_stock"; inStock: CompatibleItem[]; outOfStock: CompatibleItem[] }
    | { status: "out_of_stock_only"; outOfStock: CompatibleItem[] }
    | { status: "no_fitment_data" }
    | { status: "ambiguous"; candidateMakes: string[] };

  export async function findCompatibleInStock(
    supabase: SupabaseClient,
    params: { model: string; make?: string; year?: number }
  ): Promise<FindCompatibleResult>
  ```

**Matching rule** (pin this; the implementer writes the loop, not the rule):
1. Load every item's fitments (`listFitmentsForItems`) and every item's `qtyOnHand` (`buildStockListRows`).
2. A fitment matches `params` when: `model` is a case-insensitive substring of the fitment's `model` text, **and**, if `params.make` is given, the fitment's `makeName` equals it case-insensitively, **and**, if `params.year` is given, either the fitment's `yearFrom` is null (no year data — doesn't exclude it) or (`year >= yearFrom` and (`yearToPresent` or `yearTo` is null or `year <= yearTo`)).
3. If zero fitments match → `{ status: "no_fitment_data" }`.
4. Else if `params.make` was **not** given and the matching fitments span more than one distinct non-null `makeName` → `{ status: "ambiguous", candidateMakes: [...the distinct names] }`.
5. Else, collect the distinct items owning a matching fitment, partition by `qtyOnHand > 0` into `inStock`/`outOfStock`. If `inStock` is non-empty → `{ status: "in_stock", inStock, outOfStock }`. Otherwise → `{ status: "out_of_stock_only", outOfStock }`.

- [ ] **Step 1: Write the failing tests**

Seed via `replaceFitmentsForItem`/`createItem`/stock-in, the same admin-client seeding pattern as Task 1: an in-stock "Toyota Vios 2010-2015" fitment on one item, an out-of-stock-only "Toyota Wigo 2018-2020" fitment on another, a "Honda Vios"-free dataset (nothing named Vios under Honda) for the no-data case, a "Nissan Terra 2015-present" fitment (`yearToPresent: true`, `yearTo: null`) and a "Mitsubishi Montero" fitment with `yearFrom`/`yearTo` both null, and a "Civic" model name reused under two different makes for the ambiguous case.

```ts
test("returns in_stock with matches when make+model+year fitment exists and has stock", async () => {
  const result = await findCompatibleInStock(ownerClient, { make: "Toyota", model: "Vios", year: 2012 });
  expect(result.status).toBe("in_stock");
  expect((result as any).inStock.map((i: any) => i.itemId)).toContain(viosInStockItemId);
});

test("returns out_of_stock_only when matching items all have zero qty", async () => {
  const result = await findCompatibleInStock(ownerClient, { make: "Toyota", model: "Wigo", year: 2019 });
  expect(result.status).toBe("out_of_stock_only");
  expect((result as any).outOfStock.map((i: any) => i.itemId)).toContain(wigoOutOfStockItemId);
});

test("returns no_fitment_data when nothing matches the given make/model at all", async () => {
  const result = await findCompatibleInStock(ownerClient, { make: "Honda", model: "Vios" });
  expect(result.status).toBe("no_fitment_data");
});

test("returns no_fitment_data (not a crash) for a make that doesn't exist in car_makes at all", async () => {
  const result = await findCompatibleInStock(ownerClient, { make: "Toyotaa", model: "Vios" });
  expect(result.status).toBe("no_fitment_data");
});

test("resolves a model-only query directly when only one make has that model", async () => {
  const result = await findCompatibleInStock(ownerClient, { model: "Vios" });
  expect(result.status).not.toBe("ambiguous");
});

test("returns ambiguous with candidate makes when a model-only query matches more than one make", async () => {
  const result = await findCompatibleInStock(ownerClient, { model: "Civic" });
  expect(result.status).toBe("ambiguous");
  expect((result as any).candidateMakes.sort()).toEqual(["Honda", "Suzuki"]); // or whichever two makes were seeded
});

test("matches a year_to_present fitment for any year at or after year_from", async () => {
  const result = await findCompatibleInStock(ownerClient, { make: "Nissan", model: "Terra", year: 2024 });
  expect(result.status).not.toBe("no_fitment_data");
});

test("treats a fitment with no year data as matching regardless of the given year", async () => {
  const result = await findCompatibleInStock(ownerClient, { make: "Mitsubishi", model: "Montero", year: 1999 });
  expect(result.status).not.toBe("no_fitment_data");
});

test("make match is case-insensitive", async () => {
  const result = await findCompatibleInStock(ownerClient, { make: "toyota", model: "Vios", year: 2012 });
  expect(result.status).toBe("in_stock");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/lib/assistant-queries.test.ts`
Expected: FAIL — `findCompatibleInStock` not defined.

- [ ] **Step 3: Implement `findCompatibleInStock` in `lib/assistant-queries.ts`** per the matching rule above.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/lib/assistant-queries.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/assistant-queries.ts tests/lib/assistant-queries.test.ts
git commit -m "feat: add car-fitment compatibility query for the inventory assistant"
```

---

### Task 3: Report-totals query with cost gating

**Files:**
- Modify: `lib/assistant-queries.ts`
- Modify: `tests/lib/assistant-queries.test.ts`

**Interfaces:**
- Consumes: `canSeeCost(role, settings)` (`lib/permissions.ts`); `getDailyReport`/`getMonthlyReport`/`getAnnualReport` (`lib/reports.ts`, exact existing signatures — `(supabase, adminSupabase, ...)`); `Role`/`CostSettingsLike` types (`lib/permissions.ts`).
- Produces (used by Task 4):
  ```ts
  export interface AssistantReportResult {
    permitted: boolean;
    totals?: { purchases: number; stockOutValue: number };
  }
  export async function getReportTotals(
    supabase: SupabaseClient,
    adminSupabase: SupabaseClient,
    role: Role,
    settings: CostSettingsLike,
    params:
      | { period: "day"; date: string }
      | { period: "month"; year: number; month: number }
      | { period: "year"; year: number }
  ): Promise<AssistantReportResult>
  ```
  Check `canSeeCost(role, settings)` **first**: if false, return `{ permitted: false }` without calling any report function (no need to even hit the admin client). If true, call the matching `lib/reports.ts` function for `params.period` and return `{ permitted: true, totals: { purchases, stockOutValue } }` read off its result.

- [ ] **Step 1: Write the failing tests**

Reuse the owner/assistant/settings seeding pattern from `tests/lib/reports.test.ts` and `tests/auth/reports-gating.test.ts` (toggle `show_cost_to_assistant` via `updateSettings`, restore it in `afterAll` since `app_settings` is a shared global row).

```ts
test("owner role gets totals for a day", async () => {
  const result = await getReportTotals(ownerClient, admin, "owner", settings, { period: "day", date: today });
  expect(result.permitted).toBe(true);
  expect(result.totals).toBeDefined();
});

test("assistant role without show_cost_to_assistant gets permitted:false and no totals", async () => {
  await updateSettings(admin, { showCostToAssistant: false });
  const result = await getReportTotals(assistantClient, admin, "assistant", { showCostToAssistant: false }, { period: "day", date: today });
  expect(result).toEqual({ permitted: false });
});

test("assistant role WITH show_cost_to_assistant gets totals", async () => {
  const result = await getReportTotals(assistantClient, admin, "assistant", { showCostToAssistant: true }, { period: "day", date: today });
  expect(result.permitted).toBe(true);
  expect(result.totals).toBeDefined();
});

test("month period rolls up via getMonthlyReport", async () => {
  const result = await getReportTotals(ownerClient, admin, "owner", settings, { period: "month", year: todayYear, month: todayMonth });
  expect(result.permitted).toBe(true);
  expect(result.totals).toBeDefined();
});

test("year period rolls up via getAnnualReport", async () => {
  const result = await getReportTotals(ownerClient, admin, "owner", settings, { period: "year", year: todayYear });
  expect(result.permitted).toBe(true);
  expect(result.totals).toBeDefined();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/lib/assistant-queries.test.ts`
Expected: FAIL — `getReportTotals` not defined.

- [ ] **Step 3: Implement `getReportTotals` in `lib/assistant-queries.ts`** per the interface above.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/lib/assistant-queries.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add lib/assistant-queries.ts tests/lib/assistant-queries.test.ts
git commit -m "feat: add cost-gated report-totals query for the inventory assistant"
```

---

### Task 4: Assistant chat API route

**Files:**
- Create: `app/api/assistant/chat/route.ts`
- Test: `tests/api/assistant-chat.test.ts`
- Modify: `package.json` (add `ai`, `@ai-sdk/groq`, and `zod` as a direct dependency if Step 3 below finds the tool-schema API needs it)
- Modify: `.env.local`-adjacent docs if this project keeps one — otherwise note in the commit message that a `GROQ_API_KEY` env var (free Groq account, no card) is required locally and in Vercel's env vars for this route to answer anything.

**Interfaces:**
- Consumes: `getLowStockItems`, `getItemStock`, `findCompatibleInStock`, `getReportTotals` (Tasks 1–3, exact signatures above); `createServerClient()` (`lib/supabase/server.ts`); `createAdminClient()` (`lib/supabase/admin.ts`); `getRole(profile)` (`lib/permissions.ts`); `getSettings(supabase)` (`lib/settings.ts`) — same four-call pattern `app/api/stock-list/excel/route.ts` already uses to resolve role + settings.
- Produces: `POST` handler at `/api/assistant/chat`, consumed by Task 5's client component.

- [ ] **Step 1: Install dependencies**

```bash
npm install ai @ai-sdk/groq
```
Create a free Groq account, generate an API key, add `GROQ_API_KEY` to the local env file this project already loads (same one `NEXT_PUBLIC_SUPABASE_URL` etc. live in).

- [ ] **Step 2: Write the failing auth-gating test**

```ts
test("unauthenticated request is redirected to /login, same as other protected API routes", async () => {
  const res = await fetch(`${BASE_URL}/api/assistant/chat`, {
    method: "POST",
    redirect: "manual",
    body: JSON.stringify({ messages: [] }),
  });
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toContain("/login");
});
```
Same live-dev-server-on-localhost:3000 convention as `tests/auth/reports-gating.test.ts`/`tests/api/users.test.ts` — this route needs no auth code of its own; `middleware.ts`'s existing matcher already covers it.

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test -- tests/api/assistant-chat.test.ts` (with `npm run dev` running against the same env)
Expected: FAIL — route doesn't exist (404, not 307).

- [ ] **Step 4: Implement the route in `app/api/assistant/chat/route.ts`**

Before writing: read `node_modules/ai/docs/` for the current tool-calling agent/streaming API (what Task 1 of the design doc called "its current tool-loop agent abstraction") and `node_modules/@ai-sdk/groq/docs/` for provider setup — do not write this from memory. Resolve `role`/`settings` the same way `app/api/stock-list/excel/route.ts` does. Define exactly four tools, each a thin shim that calls the matching Task 1–3 function with the already-resolved `supabase`/`adminSupabase`/`role`/`settings`:
- `getLowStockItems` — no params.
- `getItemStock` — `{ query: string }`.
- `findCompatibleInStock` — `{ model: string, make?: string, year?: number }`.
- `getReportTotals` — the discriminated `params` union from Task 3.

System prompt must instruct the model to: only answer from tool results, never its own knowledge of car compatibility or inventory figures; use the `in_stock` / `out_of_stock_only` / `no_fitment_data` / `ambiguous` statuses from `findCompatibleInStock` exactly as the design doc's three-case-plus-clarify framing describes (ask one clarifying question on `ambiguous`, never guess a make); report `getReportTotals`'s `permitted: false` as "you don't have permission to see cost figures," never a number. Stream the response.

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test -- tests/api/assistant-chat.test.ts`
Expected: PASS

- [ ] **Step 6: Manually verify the live LLM round-trip**

This is the one piece this plan cannot cover with an automated test — it requires a real Groq API call. Run `npm run dev`, sign in, `curl`/Postman (or wait for Task 5's UI) a few real questions against `/api/assistant/chat` — a low-stock question, a report-total question as both an owner and a cost-hidden assistant, and a car question with a model that matches more than one make — and confirm the streamed answer matches what the tool actually returned. Note the result in the task's commit message or PR description; don't claim this task complete without having done it.

- [ ] **Step 7: Commit**

```bash
git add app/api/assistant/chat/route.ts tests/api/assistant-chat.test.ts package.json package-lock.json
git commit -m "feat: add the inventory assistant's chat API route"
```

---

### Task 5: Assistant chat UI

**Files:**
- Create: `components/assistant-chat.tsx`
- Test: `tests/components/assistant-chat.test.tsx`
- Modify: `app/(dashboard)/layout.tsx`

**Interfaces:**
- Consumes: `/api/assistant/chat` (Task 4, via whatever request shape the installed `@ai-sdk/react` chat hook sends — read its bundled docs, don't assume).
- Produces: `<AssistantChat />`, a self-contained client component taking no required props, rendered once from `app/(dashboard)/layout.tsx`.

- [ ] **Step 1: Install the client dependency**

```bash
npm install @ai-sdk/react
```

- [ ] **Step 2: Write the failing component test**

```tsx
test("trigger opens the chat panel, and the panel starts closed", () => {
  render(<AssistantChat />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});
test("closing the panel hides it again", () => {
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  fireEvent.click(screen.getByRole("button", { name: /close/i }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
```
Keep this test to the open/closed toggle only — don't exercise the chat hook's actual network path here (no message sent), so the test needs no `fetch` mock.

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test -- tests/components/assistant-chat.test.tsx`
Expected: FAIL — component doesn't exist.

- [ ] **Step 4: Implement `AssistantChat` in `components/assistant-chat.tsx`**

Before writing: read `node_modules/@ai-sdk/react/docs/` (or `node_modules/ai/docs/`, wherever the current chat hook's docs live) for the current streaming-chat hook API — don't assume `useChat`'s shape from memory. A header trigger button (a chat/message icon from the already-installed `lucide-react`) toggling a slide-over panel (`role="dialog"`) containing the message list and input, wired to `/api/assistant/chat` via that hook.

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test -- tests/components/assistant-chat.test.tsx`
Expected: PASS

- [ ] **Step 6: Wire it into the dashboard shell**

Modify `app/(dashboard)/layout.tsx`: render `<AssistantChat />` once inside the returned JSX (no role prop — it's visible to both roles; the cost gating that matters already happens server-side in Task 4's route, not in this component).

- [ ] **Step 7: Manually verify in the browser**

Run `npm run dev`, open any dashboard page as both an owner and an assistant account, confirm the trigger icon appears, the panel opens/closes, and a real question gets a real streamed answer (this is also where Task 4 Step 6's manual check can happen, if it hasn't yet).

- [ ] **Step 8: Commit**

```bash
git add components/assistant-chat.tsx tests/components/assistant-chat.test.tsx "app/(dashboard)/layout.tsx" package.json package-lock.json
git commit -m "feat: add the inventory assistant's chat UI to the dashboard header"
```
