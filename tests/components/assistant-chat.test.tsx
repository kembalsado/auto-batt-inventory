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
