import { render, screen, fireEvent } from "@testing-library/react";
import { AssistantChat } from "@/components/assistant-chat";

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
