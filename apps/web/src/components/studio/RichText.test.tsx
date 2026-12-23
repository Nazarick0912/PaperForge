import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { blankToRichText, richTextToBlank } from "../../lib/workspace/rich-text";
import { parseRichText, serialiseRichText, RichTextField, RichTextView } from "./RichText";
it("round trips escaped prices, inline and display maths, and line breaks", () => {
  const text = "Pay \\$5 for $x^2$.\n$$\\frac{A}{B}$$";
  expect(parseRichText(text)).toEqual([
    { text: "Pay $5 for " },
    { text: "x^2", display: false },
    { text: ".\n" },
    { text: "\\frac{A}{B}", display: true },
  ]);
  expect(serialiseRichText(parseRichText(text))).toBe(text);
});
it("edits a chip with Enter, guards invalid LaTeX, removes it and reflects external changes", () => {
  const onChange = vi.fn();
  const field = (value: string) => (
    <RichTextField label="Question" value={value} onChange={onChange} />
  );
  const { rerender } = render(field("Solve $x$."));
  fireEvent.keyDown(screen.getByRole("button", { name: "Edit equation x" }), { key: "Enter" });
  const input = screen.getByLabelText("Equation in LaTeX");
  fireEvent.change(input, { target: { value: "\\frac{" } });
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("Check");
  fireEvent.change(input, { target: { value: "x^2" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(onChange).toHaveBeenCalledWith("Solve $x^2$.");
  rerender(field("Solve $x^2$."));
  fireEvent.click(screen.getByRole("button", { name: "Edit equation x^2" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(onChange).toHaveBeenLastCalledWith("Solve .");
  rerender(field("Find $y$."));
  expect(screen.getByRole("button", { name: "Edit equation y" })).toBeInTheDocument();
});
it("pastes literal text without interpreting markup or dollars", () => {
  const onChange = vi.fn();
  render(<RichTextField label="Question" value="" onChange={onChange} />);
  const field = screen.getByRole("textbox");
  fireEvent.paste(field, { clipboardData: { getData: () => "<b>$5</b>" } });
  expect(onChange).toHaveBeenCalledWith("<b>\\$5</b>");
  expect(field.querySelector("b")).toBeNull();
});

it("keeps closing punctuation next to inline maths in both views and editable outside the chip", () => {
  const change = vi.fn();
  const value = "Point $(1, 1)$.";
  const { container } = render(
    <>
      <RichTextView value={value} />
      <RichTextField value={value} label="Coordinates" onChange={change} />
    </>,
  );
  const formulas = container.querySelectorAll(".ed-formula");
  expect(formulas).toHaveLength(2);
  for (const formula of formulas) expect(formula.nextSibling?.textContent).toBe(".");
  const field = screen.getByRole("textbox");
  field.focus();
  window.getSelection()?.collapse(formulas[1]!.nextSibling!, 0);
  expect(fireEvent.keyDown(field, { key: "Backspace" })).toBe(false);
  expect(change).toHaveBeenCalledWith("Point .");
});

it("opens the equation editor directly from a keyboard selection", () => {
  render(<RichTextField label="Prompt" value="Find " onChange={vi.fn()} />);
  const editor = screen.getByRole("textbox");
  editor.focus();
  expect(fireEvent.keyDown(editor, { altKey: true, key: "=" })).toBe(false);
  expect(screen.getByLabelText("Equation in LaTeX")).toHaveFocus();
});

function typeAt(field: HTMLElement, text: string, offset = text.length) {
  field.textContent = text;
  window.getSelection()?.collapse(field.firstChild!, offset);
  fireEvent.input(field, { inputType: "insertText", data: text[offset - 1] });
}

it.each([
  ["$5 and $6", "$5 and $".length],
  ["costs $20", "costs $".length],
  ["$A$6", "$A$".length],
  ["$ A$", "$ A$".length],
])("keeps typed dollar signs literal in %s", (text, offset) => {
  const change = vi.fn();
  render(<RichTextField label="Question" value="" onChange={change} />);
  const field = screen.getByRole("textbox");
  field.focus();
  typeAt(field, text, offset);
  expect(field.querySelector("[data-latex]")).toBeNull();
  expect(change).toHaveBeenCalledWith(text.replaceAll("$", "\\$"));
});

it("pastes equation-like text literally", () => {
  const change = vi.fn();
  render(<RichTextField label="Question" value="" onChange={change} />);
  const field = screen.getByRole("textbox");
  fireEvent.paste(field, { clipboardData: { getData: () => "$A$ and $20" } });
  expect(field.querySelector("[data-latex]")).toBeNull();
  expect(change).toHaveBeenCalledWith("\\$A\\$ and \\$20");
});

it("round trips generated runs of text and adjacent inline and display equations", () => {
  const alphabet = ["\\", "$", "x", "\n", "??", "i1:"];
  const words = ["", ...alphabet, ...alphabet.flatMap((a) => alphabet.map((b) => a + b))];
  for (const a of words)
    for (const b of words) {
      const parts = [
        { text: a },
        { text: b, display: false },
        { text: a, display: true },
        { text: b },
        { text: a },
      ];
      expect(parseRichText(serialiseRichText(parts))).toEqual(parts);
    }
});

it.each(["copy", "cut"] as const)(
  "preserves formulas on %s while sharing readable text",
  (action) => {
    const onChange = vi.fn();
    const value = "Rate $x^2$ and $$y$$.";
    render(<RichTextField label="Question" value={value} onChange={onChange} />);
    const field = screen.getByRole("textbox");
    field.focus();
    window.getSelection()!.selectAllChildren(field);
    const data = new Map<string, string>();
    const clipboardData = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type),
      get types() {
        return [...data.keys()];
      },
    };
    fireEvent[action](field, { clipboardData });
    expect(data.get("text/plain")).toBe("Rate x^2 and y.");
    if (action === "cut") expect(onChange).toHaveBeenLastCalledWith("");
    else window.getSelection()!.selectAllChildren(field);
    fireEvent.paste(field, { clipboardData });
    expect(onChange).toHaveBeenLastCalledWith(value);
    expect(field.querySelectorAll("[data-latex]")).toHaveLength(2);
  },
);

it("toggles bold and italic in the field and keeps both in the view", () => {
  const change = vi.fn();
  const view = render(<RichTextField label="Question" value="A question" onChange={change} />);
  const field = screen.getByRole("textbox");
  field.focus();
  const range = new Range();
  range.setStart(field.firstChild!, 2);
  range.setEnd(field.firstChild!, 10);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  fireEvent.keyDown(field, { ctrlKey: true, key: "b" });
  expect(field.querySelector("strong")).toHaveTextContent("question");
  fireEvent.keyDown(field, { ctrlKey: true, key: "i" });
  expect(field.querySelector("strong em")).toHaveTextContent("question");
  const value = change.mock.lastCall![0];
  view.rerender(<RichTextView value={value} />);
  expect(view.container.querySelector("strong em")).toHaveTextContent("question");
});

it("preserves literal underscores on either side of a blank through a word edit", () => {
  const sentence = (word: string) => ({
    before: [{ type: "text" as const, text: word + " foo_" }],
    after: [{ type: "text" as const, text: " now" }],
  });
  const change = vi.fn();
  render(
    <RichTextField label="Blank" value={blankToRichText(sentence("Complete"))} onChange={change} />,
  );
  const field = screen.getByRole("textbox");
  const first = document.createTreeWalker(field, NodeFilter.SHOW_TEXT).nextNode() as Text;
  first.replaceData(0, 8, "Fill");
  fireEvent.input(field);
  expect(richTextToBlank(change.mock.calls[0]![0])).toEqual(sentence("Fill"));
});
