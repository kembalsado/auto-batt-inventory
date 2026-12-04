import { render, screen, fireEvent } from "@testing-library/react";
import { ReportTrendChart, type TrendChartPoint } from "@/app/(dashboard)/reports/report-trend-chart";

// index 1's stockOutValue (1234.5) is deliberately NOT the series max
// (purchases at index 0 is higher) — a gridline label at the max would
// otherwise render the exact same "1,234.50" text as the tooltip,
// making getByText ambiguous.
const data: TrendChartPoint[] = [
  { label: "1", purchases: 2000, stockOutValue: 400 },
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

test("clicking a point's tooltip is announced to screen readers", () => {
  render(<ReportTrendChart data={data} />);
  fireEvent.click(screen.getByTestId("trend-point-1"));
  expect(screen.getByTestId("trend-tooltip")).toHaveAttribute("aria-live", "polite");
});

test("shows y-axis gridline labels formatted with no currency symbol", () => {
  const points: TrendChartPoint[] = [
    { label: "1", purchases: 900, stockOutValue: 0 },
    { label: "2", purchases: 0, stockOutValue: 0 },
  ];
  render(<ReportTrendChart data={points} />);
  expect(screen.getByText("900.00")).toBeInTheDocument();
  expect(screen.getByText("300.00")).toBeInTheDocument();
  expect(screen.queryByText(/₱/)).not.toBeInTheDocument();
});

test("thins x-axis labels for a long (day-by-day) series, keeping the first, every 5th, and the last", () => {
  const days: TrendChartPoint[] = Array.from({ length: 31 }, (_, i) => ({
    label: String(i + 1),
    purchases: 0,
    stockOutValue: 0,
  }));
  render(<ReportTrendChart data={days} />);
  expect(screen.getByText("1")).toBeInTheDocument();
  expect(screen.getByText("6")).toBeInTheDocument();
  expect(screen.getByText("31")).toBeInTheDocument();
  expect(screen.queryByText("2")).not.toBeInTheDocument();
});

test("shows all labels for a 12-point (month-by-month) series", () => {
  const months: TrendChartPoint[] = Array.from({ length: 12 }, (_, i) => ({
    label: String(i + 1),
    purchases: 0,
    stockOutValue: 0,
  }));
  render(<ReportTrendChart data={months} />);
  for (let i = 1; i <= 12; i++) {
    expect(screen.getByText(String(i))).toBeInTheDocument();
  }
});

test("each point's hit target spans the full plot height (not a small marker) and has an accessible name", () => {
  render(<ReportTrendChart data={data} />);
  const hitTarget = screen.getByRole("button", {
    name: "1: Purchases 2,000.00, Stock-out value 400.00",
  });
  expect(Number(hitTarget.getAttribute("height"))).toBeGreaterThan(100);
});
