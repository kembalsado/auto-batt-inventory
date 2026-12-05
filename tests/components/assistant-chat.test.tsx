import { render, screen, fireEvent } from "@testing-library/react";
import { AssistantChat } from "@/components/assistant-chat";

// Controls what useChat returns for the error-recovery tests below,
// without making a real network call — same reasoning the open/close
// tests above already state: this file shouldn't depend on a live route.
let mockUseChatReturn: {
  messages: unknown[];
  status: "submitted" | "streaming" | "ready" | "error";
  error: Error | undefined;
  sendMessage: () => void;
  regenerate: () => void;
};
vi.mock("@ai-sdk/react", () => ({
  useChat: () => mockUseChatReturn,
}));

beforeEach(() => {
  mockUseChatReturn = {
    messages: [],
    status: "ready",
    error: undefined,
    sendMessage: vi.fn(),
    regenerate: vi.fn(),
  };
});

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

test("a failed request shows a retry option instead of leaving the panel dead", () => {
  mockUseChatReturn.status = "error";
  mockUseChatReturn.error = new Error("fetch failed");
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
});

test("retrying calls regenerate", () => {
  mockUseChatReturn.status = "error";
  mockUseChatReturn.error = new Error("fetch failed");
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  fireEvent.click(screen.getByRole("button", { name: /retry/i }));
  expect(mockUseChatReturn.regenerate).toHaveBeenCalled();
});

test("the input stays usable after an error, instead of permanently disabled", () => {
  mockUseChatReturn.status = "error";
  mockUseChatReturn.error = new Error("fetch failed");
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.getByPlaceholderText(/ask about/i)).not.toBeDisabled();
  expect(screen.getByRole("button", { name: /^send$/i })).not.toBeDisabled();
});

test("the input IS disabled while a message is actively streaming", () => {
  mockUseChatReturn.status = "streaming";
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.getByPlaceholderText(/ask about/i)).toBeDisabled();
});

test("renders a getReportTotals chart alongside the text when permitted", () => {
  mockUseChatReturn.messages = [
    {
      id: "m1",
      role: "assistant",
      parts: [
        { type: "text", text: "Here are the totals." },
        {
          type: "tool-getReportTotals",
          state: "output-available",
          output: { permitted: true, totals: { purchases: 30000, stockOutValue: 10500 } },
        },
      ],
    },
  ];
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.getByTestId("two-value-bar-chart")).toBeInTheDocument();
  expect(screen.getByText("30,000.00")).toBeInTheDocument();
  expect(screen.getByText("10,500.00")).toBeInTheDocument();
});

test("renders no chart for getReportTotals when the caller isn't permitted", () => {
  mockUseChatReturn.messages = [
    {
      id: "m1",
      role: "assistant",
      parts: [
        { type: "text", text: "You don't have permission to see cost figures." },
        { type: "tool-getReportTotals", state: "output-available", output: { permitted: false } },
      ],
    },
  ];
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.queryByTestId("two-value-bar-chart")).not.toBeInTheDocument();
});

test("renders a getStockMovementTotals chart with quantities, no currency symbol", () => {
  mockUseChatReturn.messages = [
    {
      id: "m1",
      role: "assistant",
      parts: [
        { type: "text", text: "20 units in, 8 out this month." },
        {
          type: "tool-getStockMovementTotals",
          state: "output-available",
          output: { qtyIn: 20, qtyOut: 8 },
        },
      ],
    },
  ];
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.getByTestId("two-value-bar-chart")).toBeInTheDocument();
  expect(screen.getByText("20")).toBeInTheDocument();
  expect(screen.getByText("8")).toBeInTheDocument();
  expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
});

test("renders a getItemActivityForPeriod chart listing the items", () => {
  mockUseChatReturn.messages = [
    {
      id: "m1",
      role: "assistant",
      parts: [
        { type: "text", text: "Two items moved this month." },
        {
          type: "tool-getItemActivityForPeriod",
          state: "output-available",
          output: [
            { itemId: "a1", name: "Battery A", qtyIn: 10, qtyOut: 3 },
            { itemId: "b2", name: "Battery B", qtyIn: 5, qtyOut: 0 },
          ],
        },
      ],
    },
  ];
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.getByTestId("item-activity-bar-chart")).toBeInTheDocument();
  expect(screen.getByText("Battery A")).toBeInTheDocument();
  expect(screen.getByText("Battery B")).toBeInTheDocument();
});

test("renders no chart for getItemActivityForPeriod when nothing moved", () => {
  mockUseChatReturn.messages = [
    {
      id: "m1",
      role: "assistant",
      parts: [
        { type: "text", text: "Nothing moved this month." },
        { type: "tool-getItemActivityForPeriod", state: "output-available", output: [] },
      ],
    },
  ];
  render(<AssistantChat />);
  fireEvent.click(screen.getByRole("button", { name: /assistant|chat/i }));
  expect(screen.queryByTestId("item-activity-bar-chart")).not.toBeInTheDocument();
});
