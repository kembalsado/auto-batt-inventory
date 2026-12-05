import { buildSystemPrompt } from "@/lib/assistant-system-prompt";

test("anchors the model to the given date so relative periods resolve correctly", () => {
  const prompt = buildSystemPrompt("2026-12-05", "owner", true);
  expect(prompt).toContain("2026-12-05");
});

test("still instructs the model to only answer from tool results", () => {
  const prompt = buildSystemPrompt("2026-12-05", "owner", true);
  expect(prompt).toMatch(/never from your own knowledge/i);
});

test("tells the model the signed-in user is the owner, permitted to see cost figures", () => {
  const prompt = buildSystemPrompt("2026-12-05", "owner", true);
  expect(prompt).toMatch(/owner/i);
  expect(prompt).toMatch(/permitted to see cost/i);
});

test("tells the model the signed-in user cannot see cost figures, without asking them to prove it", () => {
  const prompt = buildSystemPrompt("2026-12-05", "assistant", false);
  expect(prompt).toMatch(/not permitted to see cost/i);
  expect(prompt).toMatch(/don't ask them to .*who they are/i);
});

test("tells the model an assistant whose owner has opted them into cost visibility can see cost figures", () => {
  const prompt = buildSystemPrompt("2026-12-05", "assistant", true);
  expect(prompt).toMatch(/permitted to see cost/i);
});
