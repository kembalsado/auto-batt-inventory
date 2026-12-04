import { render, screen, fireEvent } from "@testing-library/react";
import { ReportTrendChart, type TrendChartPoint } from "@/app/(dashboard)/reports/report-trend-chart";

const data: TrendChartPoint[] = [
  { label: "1", purchases: 1000, stockOutValue: 400 },
  { label: "2", purchases: 0, stockOutValue: 1234.5 },
];

test("renders a legend naming both series", () => {
  render(<ReportTrendChart data={data} />);
  expect(screen.getByText("Purchases")).toBeInTheDocument();
  expect(screen.getByText("Stock-out value")).toBeInTheDocument();
});

test("is hidden from print", () => {
  render(<ReportTrendChart data={data} />);
  expect(screen.getByTestId("report-trend-chart")).toHaveClass("print:hidden");
});

test("renders without error when every value is zero", () => {
  const zeroed = data.map((d) => ({ ...d, purchases: 0, stockOutValue: 0 }));
  expect(() => render(<ReportTrendChart data={zeroed} />)).not.toThrow();
});

test("clicking a data point reveals both series' exact values, formatted with no currency symbol", () => {
  render(<ReportTrendChart data={data} />);
  fireEvent.click(screen.getByTestId("trend-point-1"));
  expect(screen.getByText("1,234.50")).toBeInTheDocument();
  expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
});
