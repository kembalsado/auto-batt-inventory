import { render, screen, fireEvent, within } from "@testing-library/react";
import { FitmentTagEditor } from "@/app/(dashboard)/items/fitment-tag-editor";

const makes = [{ id: "m1", name: "Toyota" }];

test("starts with the initial chips rendered and serialized into the hidden field", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2018, yearToPresent: false }]} />
  );
  // Scoped to the chip itself, not a bare screen.getByText(/Toyota/) —
  // the Make select below also has an option literally reading "Toyota",
  // so an unscoped query is ambiguous (finds both). Asserting on the
  // chip's own container keeps this test unambiguous without resorting to
  // an accessible-name-only check that wouldn't catch the chip rendering
  // the wrong text.
  const chip = container.querySelector('[data-slot="badge"]') as HTMLElement;
  expect(chip).toHaveTextContent(/Toyota/);
  expect(chip).toHaveTextContent(/Vios/);
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2018, yearToPresent: false }]);
});

test("the Make select renders each make's name as real visible option text, not just an accessible label", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  const select = screen.getByLabelText(/^make$/i) as HTMLSelectElement;
  // getByText matches DOM textContent, not the `label` attribute — this
  // fails if an <option> carries its name only via `label` with no text
  // child (the bug: the option's accessible name is set, but a real
  // browser renders nothing visible in the dropdown).
  const option = within(select).getByText("Toyota") as HTMLOptionElement;
  expect(option.tagName).toBe("OPTION");
  expect(option.value).toBe("m1");
});

test("Add appends a new chip (no id) with the entered fields, and updates the hidden field", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Terra" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(screen.getByText(/Terra/)).toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Terra", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]);
});

test("Add mirrors a lone Year-from value into Year-to instead of leaving a literal null", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Avanza" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2020" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(screen.getByText(/Avanza/)).toBeInTheDocument();
  expect(screen.queryByText(/null/i)).not.toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Avanza", variant: null, yearFrom: 2020, yearTo: 2020, yearToPresent: false }]);
});

test("Add mirrors a lone Year-to value into Year-from, the symmetric case", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Avanza" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "2020" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(screen.queryByText(/null/i)).not.toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Avanza", variant: null, yearFrom: 2020, yearTo: 2020, yearToPresent: false }]);
});

test("Add does nothing when every field is empty", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(screen.queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
});

test("Add is disabled while the add-row is empty and enabled once any field is filled", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  const add = screen.getByRole("button", { name: /add/i });
  expect(add).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "2020" } });
  expect(add).toBeEnabled();
});

test("Add accepts a Year-to-only entry, mirroring it into Year-from", () => {
  // The empty-row guard used to omit yearTo, so a lone Year-to was
  // silently rejected even though the mirroring logic handles that case.
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "2020" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: null, variant: null, yearFrom: 2020, yearTo: 2020, yearToPresent: false }]);
});

test("Year-from carries the same 1900..next-year bounds the old single Year field had", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  const input = screen.getByLabelText(/year from/i);
  expect(input).toHaveAttribute("min", "1900");
  expect(input).toHaveAttribute("max", String(new Date().getFullYear() + 1));
});

test("Add refuses an inverted year range instead of adding a nonsense 2022–2018 chip", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2022" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "2018" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(screen.queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([]);
  // A right-way-round range from the same two fields still works.
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2018" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "2022" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: 2018, yearTo: 2022, yearToPresent: false }]);
});

test("pressing Enter in the Model input adds the chip instead of submitting the surrounding form", () => {
  // Regression test: these inputs live inside the Add/Edit Item page's
  // <form>, whose only type="submit" control is Save. Without an
  // onKeyDown handler, Enter triggers implicit form submission — the item
  // saves and the half-typed tag is silently discarded. The chip
  // assertion is the load-bearing one (jsdom does not implement implicit
  // submission, so onSubmit would not fire here either way); onSubmit is
  // asserted too so the test still means something in a real browser.
  const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
  const { container } = render(
    <form onSubmit={onSubmit}>
      <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />
      <button type="submit">Save</button>
    </form>
  );
  const model = screen.getByLabelText(/model/i);
  fireEvent.change(model, { target: { value: "Terra" } });
  fireEvent.keyDown(model, { key: "Enter" });

  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: /remove/i })).toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Terra", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]);
  // The add-row is cleared, same as clicking Add.
  expect((model as HTMLInputElement).value).toBe("");
});

test("Enter adds the chip from the Variant, Year-from and Year-to inputs too", () => {
  const cases: [RegExp, string][] = [
    [/variant/i, "E"],
    [/year from/i, "2020"],
    [/year to/i, "2020"],
  ];
  for (const [label, value] of cases) {
    const { container, unmount } = render(
      <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />
    );
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter" });
    const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
    expect(JSON.parse(hidden.value)).toHaveLength(1);
    unmount();
  }
});

test("removing a chip drops it from both the display and the hidden field", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2018, yearTo: 2018, yearToPresent: false }]} />
  );
  fireEvent.click(screen.getByRole("button", { name: /remove/i }));
  expect(screen.queryByText(/Vios/)).not.toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([]);
});

test("Model suggestions are filtered to the selected Make", () => {
  const testMakes = [
    { id: "toyota-id", name: "Toyota" },
    { id: "honda-id", name: "Honda" },
  ];
  const models = [
    { id: "m1", makeId: "toyota-id", name: "Vios" },
    { id: "m2", makeId: "toyota-id", name: "Innova" },
    { id: "m3", makeId: "honda-id", name: "Civic" },
  ];
  render(<FitmentTagEditor makes={testMakes} models={models} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "toyota-id" } });
  const datalist = document.getElementById("fitment-model-suggestions");
  const values = Array.from(datalist!.querySelectorAll("option")).map(
    (option) => option.getAttribute("value")
  );
  expect(values).toContain("Vios");
  expect(values).toContain("Innova");
  expect(values).not.toContain("Civic");
});

test("Add is blocked, with a visible message, when Make + Model matches an existing chip case/whitespace-insensitively, even with a different Variant and Year", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: "E", yearFrom: 2015, yearTo: 2018, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: " VIOS " } });
  fireEvent.change(screen.getByLabelText(/variant/i), { target: { value: "G" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2020" } });

  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();
  expect(screen.getByText(/already added/i)).toBeInTheDocument();

  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(1);
});

test("Enter in the Model input does not add a duplicate chip either, since it calls handleAdd directly", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  const model = screen.getByLabelText(/model/i);
  fireEvent.change(model, { target: { value: "Vios" } });
  fireEvent.keyDown(model, { key: "Enter" });

  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(1);
});

test("a different Model under the same Make is not blocked", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Innova" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(2);
});

test("the same Model text under no Make matches an existing no-Make chip, and is not blocked when Make differs", () => {
  render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: null, model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]} />
  );
  // No Make selected + same Model text as the existing no-Make chip: blocked.
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();

  // Picking a Make exempts it, since Make no longer matches (null !== "m1").
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeEnabled();
});

test("removing the conflicting chip re-enables adding the same Make + Model", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: /remove/i }));
  expect(screen.getByRole("button", { name: /add/i })).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]);
});

test("a second variant-only fitment (blank Make and Model) is not blocked as a duplicate of the first", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: null, model: null, variant: "Diesel", yearFrom: null, yearTo: null, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText(/variant/i), { target: { value: "Gasoline" } });
  expect(screen.getByRole("button", { name: /add/i })).toBeEnabled();
  expect(screen.queryByText(/already added/i)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(2);
});

test("the duplicate message has role=alert, like every other inline error in this app", () => {
  render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: null, yearTo: null, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  expect(screen.getByRole("alert")).toHaveTextContent(/already added/i);
});

test("typing P into Year-to marks the fitment Present, rendering \"<Year-from>–Present\"", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2015" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "P" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));

  expect(screen.getByText(/2015–Present/)).toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: 2015, yearTo: null, yearToPresent: true }]);
});

test("Year-to accepts lowercase p with surrounding whitespace, same as uppercase P", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2015" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: " p " } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));

  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([{ id: undefined, makeId: null, model: "Vios", variant: null, yearFrom: 2015, yearTo: null, yearToPresent: true }]);
});

test("Present with no Year-from is refused, same convention as an inverted year range", () => {
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "P" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));

  expect(screen.queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([]);
});

test("the Year-to input is a plain text field, not a number field, so it can accept P", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  expect(screen.getByLabelText(/year to/i)).toHaveAttribute("type", "text");
});

test("Add refuses a non-numeric or out-of-range Year-to instead of silently corrupting the fitment", () => {
  // type="text" accepts any keystroke, unlike the number input it
  // replaced — "present" (the word the UI itself displays!) or a
  // bounds-violating number must be refused, not turned into NaN/null.
  const { container } = render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2015" } });

  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "present" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  let hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([]);

  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "20200" } });
  fireEvent.click(screen.getByRole("button", { name: /add/i }));
  hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toEqual([]);
});

test("the Year-to placeholder hints that P is accepted for Present", () => {
  render(<FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]} initialFitments={[]} />);
  expect(screen.getByLabelText(/year to/i)).toHaveAttribute("placeholder", "Year or P");
});

test("a Present year does not exempt a Make + Model duplicate", () => {
  const { container } = render(
    <FitmentTagEditor makes={makes} models={[]} variantSuggestions={[]}
      initialFitments={[{ key: "k1", id: "f1", makeId: "m1", model: "Vios", variant: null, yearFrom: 2015, yearTo: 2018, yearToPresent: false }]} />
  );
  fireEvent.change(screen.getByLabelText("Make"), { target: { value: "m1" } });
  fireEvent.change(screen.getByLabelText(/model/i), { target: { value: "Vios" } });
  fireEvent.change(screen.getByLabelText(/year from/i), { target: { value: "2020" } });
  fireEvent.change(screen.getByLabelText(/year to/i), { target: { value: "P" } });

  expect(screen.getByRole("button", { name: /add/i })).toBeDisabled();
  const hidden = container.querySelector('input[name="fitments"]') as HTMLInputElement;
  expect(JSON.parse(hidden.value)).toHaveLength(1);
});

test("Model suggestions show every model, deduped, when no Make is selected", () => {
  const testMakes = [
    { id: "toyota-id", name: "Toyota" },
    { id: "honda-id", name: "Honda" },
  ];
  const models = [
    { id: "m1", makeId: "toyota-id", name: "Vios" },
    { id: "m2", makeId: "toyota-id", name: "Innova" },
    { id: "m3", makeId: "honda-id", name: "Civic" },
  ];
  render(<FitmentTagEditor makes={testMakes} models={models} variantSuggestions={[]} initialFitments={[]} />);
  const datalist = document.getElementById("fitment-model-suggestions");
  const values = Array.from(datalist!.querySelectorAll("option")).map(
    (option) => option.getAttribute("value")
  );
  expect(values).toContain("Vios");
  expect(values).toContain("Civic");
});
