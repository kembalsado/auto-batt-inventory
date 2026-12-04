"use client";

import { useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { MessageCircle, X } from "lucide-react";

/**
 * Header trigger + slide-over chat panel for the inventory assistant.
 * Self-contained: no props, visible to both roles — the cost gating
 * that matters happens server-side in `/api/assistant/chat`
 * (`lib/assistant-queries.ts`'s `getReportTotals`), not here.
 */
export function AssistantChat() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const { messages, sendMessage, status, error, regenerate } = useChat({
    transport: new DefaultChatTransport({ api: "/api/assistant/chat" }),
  });
  // `status` becomes "error" on a failed request and only leaves it via
  // `regenerate()`/a new message — never on its own (confirmed against
  // the installed ai package's source). Gating the controls on
  // `status !== "ready"` left `"error"` indistinguishable from
  // "submitted"/"streaming" and permanently disabled them with no way
  // to recover short of a page reload.
  const isBusy = status === "submitted" || status === "streaming";

  return (
    <>
      <button
        type="button"
        aria-label="Open assistant chat"
        onClick={() => setOpen(true)}
        className="fixed bottom-4 right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg"
      >
        <MessageCircle className="h-6 w-6" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Inventory assistant"
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-sm flex-col border-l bg-background shadow-xl"
        >
          <div className="flex items-center justify-between border-b p-4">
            <h2 className="text-sm font-semibold">Inventory assistant</h2>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setOpen(false)}
              className="text-muted-foreground"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {messages.map((message) => (
              <div key={message.id} className="mb-3 text-sm">
                <span className="font-medium">
                  {message.role === "user" ? "You: " : "Assistant: "}
                </span>
                {message.parts.map((part, index) =>
                  part.type === "text" ? <span key={index}>{part.text}</span> : null
                )}
              </div>
            ))}
            {error && (
              <div className="mb-3 flex items-center justify-between gap-2 rounded border border-destructive/30 bg-destructive/10 p-2 text-sm text-destructive">
                <span>Something went wrong. Please try again.</span>
                <button
                  type="button"
                  onClick={() => regenerate()}
                  className="shrink-0 font-medium underline"
                >
                  Retry
                </button>
              </div>
            )}
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (input.trim()) {
                sendMessage({ text: input });
                setInput("");
              }
            }}
            className="flex gap-2 border-t p-4"
          >
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              disabled={isBusy}
              placeholder="Ask about stock, reports, or a car..."
              className="flex-1 rounded border px-2 py-1 text-sm"
            />
            <button
              type="submit"
              disabled={isBusy}
              className="rounded bg-primary px-3 py-1 text-sm text-primary-foreground"
            >
              Send
            </button>
          </form>
        </div>
      )}
    </>
  );
}
