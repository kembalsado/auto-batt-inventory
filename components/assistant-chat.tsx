"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { Bot, MessageCircle, SendHorizontal, Sparkles, User, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MarkdownLite } from "@/components/markdown-lite";
import { TwoValueBarChart } from "@/components/two-value-bar-chart";
import { ItemActivityBarChart } from "@/components/item-activity-bar-chart";
import { formatCurrency } from "@/lib/format";

/** Shape `getReportTotals` actually returns (lib/assistant-queries.ts) —
 * cast explicitly rather than relying on generic inference, since
 * `useChat()` isn't parameterized with this app's own tool types (same
 * reasoning the AI SDK's own generative-UI docs example casts tool
 * output: node_modules/ai/docs/04-ai-sdk-ui/04-generative-user-interfaces.mdx). */
interface ReportTotalsOutput {
  permitted: boolean;
  totals?: { purchases: number; stockOutValue: number };
}

/** Shape `getStockMovementTotals` returns (lib/reports.ts). */
interface StockMovementTotalsOutput {
  qtyIn: number;
  qtyOut: number;
}

/** Shape `getItemActivityForPeriod` returns (lib/assistant-queries.ts) —
 * only the fields the chat chart needs; `costIn`/`costOut` stay in the
 * model's own text, not the chart. */
interface ItemActivityOutput {
  itemId: string;
  name: string;
  qtyIn: number;
  qtyOut: number;
}

/**
 * Builds the chart(s), if any, for one assistant message's tool results —
 * rendered alongside the model's text, never instead of it. Each chart
 * only appears when there's real data to show: `getReportTotals` is
 * skipped entirely when `permitted` is false (the model's own text
 * already explains why), and `getItemActivityForPeriod` is skipped when
 * the period had no active items.
 */
function chartsForParts(parts: readonly { type: string }[]): ReactNode[] {
  const charts: ReactNode[] = [];

  for (const part of parts) {
    const typed = part as { type: string; state?: string; output?: unknown };
    if (typed.state !== "output-available") continue;

    if (typed.type === "tool-getReportTotals") {
      const output = typed.output as ReportTotalsOutput;
      if (output.permitted && output.totals) {
        charts.push(
          <TwoValueBarChart
            key="getReportTotals"
            labelA="Purchases"
            valueA={output.totals.purchases}
            labelB="Stock-out value"
            valueB={output.totals.stockOutValue}
            formatValue={formatCurrency}
          />
        );
      }
    }

    if (typed.type === "tool-getStockMovementTotals") {
      const output = typed.output as StockMovementTotalsOutput;
      charts.push(
        <TwoValueBarChart
          key="getStockMovementTotals"
          labelA="In"
          valueA={output.qtyIn}
          labelB="Out"
          valueB={output.qtyOut}
          formatValue={(n) => n.toLocaleString()}
        />
      );
    }

    if (typed.type === "tool-getItemActivityForPeriod") {
      const output = typed.output as ItemActivityOutput[];
      if (output.length > 0) {
        charts.push(<ItemActivityBarChart key="getItemActivityForPeriod" items={output} />);
      }
    }
  }

  return charts;
}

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

  const lastMessage = messages[messages.length - 1];
  const isWaitingForReply = isBusy && (!lastMessage || lastMessage.role === "user");

  const bottomRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, isWaitingForReply]);

  return (
    <>
      {!open && (
        <button
          type="button"
          aria-label="Open assistant chat"
          onClick={() => setOpen(true)}
          className="fixed bottom-4 right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-all hover:scale-105 hover:shadow-xl active:scale-95"
        >
          <MessageCircle className="h-6 w-6" />
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Inventory assistant"
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-sm flex-col border-l border-border bg-background shadow-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border p-4">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <Bot className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold leading-none">Inventory assistant</h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  Stock, reports, and fitment
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close"
              onClick={() => setOpen(false)}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div
            role="log"
            aria-live="polite"
            className="flex-1 space-y-3 overflow-y-auto p-4"
          >
            {messages.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
                  <Sparkles className="h-5 w-5 text-primary" />
                </div>
                <p>Ask about stock levels, car-part fitment, or sales reports.</p>
              </div>
            )}

            {messages.map((message) => {
              const text = message.parts
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("");

              if (!text.trim()) return null;

              const isUser = message.role === "user";
              const charts = isUser ? [] : chartsForParts(message.parts);
              return (
                <div
                  key={message.id}
                  className={cn("flex items-end gap-2", isUser && "flex-row-reverse")}
                >
                  <div
                    className={cn(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                      isUser ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
                    )}
                  >
                    {isUser ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
                  </div>
                  <div
                    className={cn(
                      "max-w-[80%] rounded-2xl px-3 py-2 text-sm leading-relaxed",
                      isUser
                        ? "rounded-tr-sm bg-primary text-primary-foreground"
                        : "rounded-tl-sm bg-muted text-foreground"
                    )}
                  >
                    <MarkdownLite text={text} />
                    {charts.length > 0 && (
                      <div className="mt-2 flex flex-col gap-2 border-t border-border/50 pt-2">
                        {charts}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {isWaitingForReply && (
              <div className="flex items-end gap-2">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
                  <Bot className="h-3.5 w-3.5" />
                </div>
                <div className="flex items-center gap-1 rounded-2xl rounded-tl-sm bg-muted px-3 py-2.5">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.3s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60 [animation-delay:-0.15s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground/60" />
                </div>
              </div>
            )}

            {error && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2 text-sm text-destructive">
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

            <div ref={bottomRef} />
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (input.trim()) {
                sendMessage({ text: input });
                setInput("");
              }
            }}
            className="flex items-center gap-2 border-t border-border p-3"
          >
            <Input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              disabled={isBusy}
              placeholder="Ask about stock, reports, or a car..."
              className="h-10 rounded-full px-4"
            />
            <Button
              type="submit"
              size="icon-lg"
              disabled={isBusy}
              aria-label="Send"
              className="shrink-0 rounded-full"
            >
              <SendHorizontal className="h-4 w-4" />
            </Button>
          </form>
        </div>
      )}
    </>
  );
}
