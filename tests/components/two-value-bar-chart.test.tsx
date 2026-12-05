import { render, screen } from "@testing-library/react";
import { TwoValueBarChart } from "@/components/two-value-bar-chart";
import { formatCurrency } from "@/lib/format";

test("renders both labels and their formatted values", () => {
  render(
    <TwoValueBarChart
      labelA="Purchases"
      valueA={30000}
      labelB="Stock-out value"
      valueB={10500}
      formatValue={formatCurrency}
    />
  );
  expect(screen.getByText("Purchases")).toBeInTheDocument();
  expect(screen.getByText("30,000.00")).toBeInTheDocument();
  expect(screen.getByText("Stock-out value")).toBeInTheDocument();
  expect(screen.getByText("10,500.00")).toBeInTheDocument();
});

test("renders without error when both values are zero", () => {
  expect(() =>
    render(
      <TwoValueBarChart
        labelA="In"
        valueA={0}
        labelB="Out"
        valueB={0}
        formatValue={(n) => String(n)}
      />
    )
  ).not.toThrow();
});

test("uses a plain formatter for quantities, with no currency symbol", () => {
  render(
    <TwoValueBarChart
      labelA="In"
      valueA={20}
      labelB="Out"
      valueB={6}
      formatValue={(n) => n.toLocaleString()}
    />
  );
  expect(screen.getByText("20")).toBeInTheDocument();
  expect(screen.getByText("6")).toBeInTheDocument();
  expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
});
