import { buildSystemPrompt } from "@/lib/assistant-system-prompt";

test("anchors the model to the given date so relative periods resolve correctly", () => {
  const prompt = buildSystemPrompt("2026-12-05");
  expect(prompt).toContain("2026-12-05");
});

test("still instructs the model to only answer from tool results", () => {
  const prompt = buildSystemPrompt("2026-12-05");
  expect(prompt).toMatch(/never from your own knowledge/i);
});
