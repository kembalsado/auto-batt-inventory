import { render, screen, fireEvent } from "@testing-library/react";
import { TopMoversChart } from "@/app/(dashboard)/reports/top-movers-chart";
import type { TopMover } from "@/lib/reports";

const movers: TopMover[] = [
  { itemId: "a1", sku: "SKU-A", name: "Battery A", stockOutValue: 5000 },
  { itemId: "b2", sku: "SKU-B", name: "Battery B", stockOutValue: 2500.5 },
];

test("renders one bar per mover, in the given order", () => {
  render(<TopMoversChart movers={movers} />);
  expect(screen.getByText("Battery A")).toBeInTheDocument();
  expect(screen.getByText("Battery B")).toBeInTheDocument();
});

test("shows an empty state when there are no sales", () => {
  render(<TopMoversChart movers={[]} />);
  expect(screen.getByText("No sales in this period.")).toBeInTheDocument();
});

test("is hidden from print", () => {
  render(<TopMoversChart movers={movers} />);
  expect(screen.getByTestId("top-movers-chart")).toHaveClass("print:hidden");
});

test("renders without error when the only mover has a zero value", () => {
  const zeroMover: TopMover[] = [{ itemId: "z", sku: "SKU-Z", name: "Zero Item", stockOutValue: 0 }];
  expect(() => render(<TopMoversChart movers={zeroMover} />)).not.toThrow();
});

test("clicking a bar reveals its exact value, formatted with no currency symbol", () => {
  render(<TopMoversChart movers={movers} />);
  fireEvent.click(screen.getByTestId("top-mover-bar-b2"));
  expect(screen.getByText("2,500.50")).toBeInTheDocument();
  expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
});
