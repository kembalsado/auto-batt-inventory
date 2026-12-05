import { render, screen } from "@testing-library/react";
import { ItemActivityBarChart } from "@/components/item-activity-bar-chart";

const items = [
  { itemId: "a1", name: "Battery A", qtyIn: 10, qtyOut: 3 },
  { itemId: "b2", name: "Battery B", qtyIn: 5, qtyOut: 0 },
];

test("renders each item's name and its qty in/out", () => {
  render(<ItemActivityBarChart items={items} />);
  expect(screen.getByText("Battery A")).toBeInTheDocument();
  expect(screen.getByText("Battery B")).toBeInTheDocument();
  expect(screen.getByText(/in:\s*10/i)).toBeInTheDocument();
  expect(screen.getByText(/out:\s*3/i)).toBeInTheDocument();
});

test("renders nothing for an empty item list", () => {
  const { container } = render(<ItemActivityBarChart items={[]} />);
  expect(container).toBeEmptyDOMElement();
});

test("renders without error when every item has zero activity", () => {
  const zeroed = items.map((i) => ({ ...i, qtyIn: 0, qtyOut: 0 }));
  expect(() => render(<ItemActivityBarChart items={zeroed} />)).not.toThrow();
});

test("ranks items by total activity, highest first, regardless of input order", () => {
  const unordered = [
    { itemId: "low", name: "Low Activity", qtyIn: 1, qtyOut: 0 },
    { itemId: "high", name: "High Activity", qtyIn: 50, qtyOut: 20 },
  ];
  render(<ItemActivityBarChart items={unordered} />);
  const names = screen.getAllByTestId("item-activity-name").map((el) => el.textContent);
  expect(names).toEqual(["High Activity", "Low Activity"]);
});

test("caps the list to the top 8 most active items", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    itemId: `item-${i}`,
    name: `Item ${i}`,
    qtyIn: 12 - i, // item-0 is the most active, item-11 the least
    qtyOut: 0,
  }));
  render(<ItemActivityBarChart items={many} />);
  expect(screen.getAllByTestId("item-activity-name")).toHaveLength(8);
  expect(screen.getByText("Item 0")).toBeInTheDocument();
  expect(screen.queryByText("Item 11")).not.toBeInTheDocument();
});
