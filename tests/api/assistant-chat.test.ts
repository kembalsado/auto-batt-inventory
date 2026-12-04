import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { createBrowserClient } from "@/lib/supabase/client";

// This file exercises the real POST /api/assistant/chat route over HTTP
// (not by importing the route handler directly) — same documented
// pre-existing dependency on a live `next dev` server as
// tests/auth/reports-gating.test.ts/tests/api/users.test.ts. Port 3002,
// not the project's usual 3000/3001 — this worktree runs its own `next
// dev` alongside the main checkout's and another worktree's, both
// already bound to those ports.
const BASE_URL = "http://localhost:3002";
const PASSWORD = "test-password-123";

// Signs in via the real browser client so @supabase/ssr writes an actual
// session cookie to `document.cookie` (vitest's jsdom environment defaults
// its origin to http://localhost:3000, which the cookie's Domain/Path
// still matches for a plain-replay fetch to a different port on the same
// host), then hands back the Cookie header to replay with plain `fetch` —
// the same technique tests/auth/reports-gating.test.ts uses.
async function signInCookieHeader(email: string, password: string): Promise<string> {
  const supabase = createBrowserClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return document.cookie;
}

test("unauthenticated request is redirected to /login, same as other protected API routes", async () => {
  const res = await fetch(`${BASE_URL}/api/assistant/chat`, {
    method: "POST",
    redirect: "manual",
    body: JSON.stringify({ messages: [] }),
  });
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toContain("/login");
});

describe("authenticated request reaches the route", () => {
  const admin = createAdminClient();
  let ownerId: string;
  let ownerEmail: string;

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);
    ownerEmail = `test-assistant-chat-owner-${runId}@example.com`;
    const { data: user } = await admin.auth.admin.createUser({
      email: ownerEmail,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { role: "owner" },
    });
    ownerId = user!.user!.id;
  });

  afterAll(async () => {
    await admin.auth.admin.deleteUser(ownerId);
  });

  // Proves the route itself exists and runs (reached past middleware,
  // past Next.js's routing, into the handler) rather than 404ing — the
  // thing the unauthenticated test above can't prove, since middleware
  // redirects an unauthenticated request to ANY path, existing or not,
  // before Next.js ever resolves whether a route is there to 404 on.
  // Watched to genuinely fail (404) before app/api/assistant/chat/route.ts
  // existed, and to pass once it did — the real RED/GREEN proof for this
  // task. What the agent actually answers, which needs a live
  // GROQ_API_KEY, is covered by this task's manual-verification step
  // instead (the plan's Task 4 Step 6), not by this automated test.
  test("does not 404 for a signed-in user", async () => {
    const cookie = await signInCookieHeader(ownerEmail, PASSWORD);

    const res = await fetch(`${BASE_URL}/api/assistant/chat`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          { id: randomUUID(), role: "user", parts: [{ type: "text", text: "hello" }] },
        ],
      }),
    });

    expect(res.status).not.toBe(404);
  });
});
