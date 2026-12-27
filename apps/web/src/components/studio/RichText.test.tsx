import { fireEvent, render, screen } from "@testing-library/react";
import { PortableContentSchema } from "@paperforge/shared";
import { describe, expect, it, vi } from "vitest";
import {
  blankToRichText,
  contentToRichText,
  richTextToBlank,
  richTextToContent,
} from "../../lib/workspace/rich-text";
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
it.each([true, false])(
  "keeps the selection and value on an image-only paste (equations %s)",
  (equations) => {
    const onChange = vi.fn();
    render(
      <RichTextField
        label="Question"
        value="Keep this"
        equations={equations}
        onChange={onChange}
      />,
    );
    const field = screen.getByRole("textbox");
    field.focus();
    window.getSelection()!.selectAllChildren(field);
    fireEvent.paste(field, { clipboardData: { types: ["image/png"], getData: () => "" } });
    expect(field).toHaveTextContent("Keep this");
    expect(window.getSelection()!.toString()).toBe("Keep this");
    expect(onChange).not.toHaveBeenCalled();
  },
);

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

it("keeps dollar signs literal while typing a backtick pair", () => {
  const { field, change } = editable("");
  field.focus();
  const text = "Use `$x$`";
  for (let i = 1; i <= text.length; i++) {
    typeAt(field, text.slice(0, i));
    expect(field.querySelector("[data-latex]")).toBeNull();
  }
  expect(change).toHaveBeenLastCalledWith("Use `\\$x\\$`");
});

it.each([
  ["", "Start `abc` end$y$"],
  ["end", "Start `abc` $y$"],
])(
  "keeps the selection %j when inline code formats before inserting an equation",
  (selected, expected) => {
    const { field, change } = editable("");
    field.focus();
    const text = "Start `abc` end";
    typeAt(field, text);
    window
      .getSelection()!
      .setBaseAndExtent(
        field.firstChild!,
        text.length - selected.length,
        field.firstChild!,
        text.length,
      );
    const button = screen.getByRole("button", { name: "Insert equation" });
    button.focus();
    expect(codeIn(field)).toEqual(["`abc`"]);
    fireEvent.click(button);
    fireEvent.change(screen.getByLabelText("Equation in LaTeX"), { target: { value: "y" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(change).toHaveBeenLastCalledWith(expected);
  },
);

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
    const value = "Rate $x^2$ and\n$$y$$\n.";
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
    expect(data.get("text/plain")).toBe("Rate x^2 and\ny\n.");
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

const codeIn = (container: Element) =>
  Array.from(container.querySelectorAll(".ed-code"), (code) => code.textContent);
function caretOffset(field: HTMLElement) {
  const { anchorNode, anchorOffset } = window.getSelection()!;
  const before = new Range();
  before.setStart(field, 0);
  before.setEnd(anchorNode!, anchorOffset);
  return before.toString().length;
}
/** Places the caret after `offset` characters and returns its text node. */
function placeCaret(field: HTMLElement, offset: number) {
  field.focus();
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode() as Text;
  while (offset > node.length) {
    offset -= node.length;
    node = walker.nextNode() as Text;
  }
  window.getSelection()!.collapse(node, offset);
  return { node, offset };
}
function editable(value: string) {
  const change = vi.fn<(value: string) => void>();
  const view = render(<RichTextField label="Question" value={value} onChange={change} />);
  return { ...view, change, field: screen.getByRole("textbox") };
}

it("shows paired backticks as code in the view and leaves other backticks alone", () => {
  const { container, rerender } = render(<RichTextView value="Close it with `</button>`." />);
  expect(container.textContent).toBe("Close it with </button>.");
  expect(codeIn(container)).toEqual(["</button>"]);
  expect(container.querySelector("button")).toBeNull();
  rerender(<RichTextView value={"One ` here\n`` a`b `` and `\\b1:c` but `$x$`"} />);
  expect(codeIn(container)).toEqual(["a`b", "c"]);
  expect(container.querySelector("code strong")).toHaveTextContent("c");
  expect(container.textContent).toContain("One ` here\na`b and c but `");
});

it("keeps every backtick when a question is opened, and hides only the pairs", () => {
  const value = "Say \\b4:what `<b \\j2:id` does.\nWrite `` a`b `` and $x$. One ` stays.";
  const { field, change } = editable(value);
  expect(codeIn(field)).toEqual(["`<b id`", "`` a`b ``"]);
  expect(Array.from(field.querySelectorAll(".ed-code-mark"), (mark) => mark.textContent)).toEqual([
    "`",
    "`",
    "`` ",
    " ``",
  ]);
  field.focus();
  field.blur();
  expect(change).not.toHaveBeenCalled();
  fireEvent.input(field);
  expect(change).toHaveBeenLastCalledWith(value);
});

const samples = ["ab`c`de", "`<i>` or `</i>`", "``a`b`` `", "`one\ntwo` `x`", "`` ` `` `"];

it.each(samples)("types and deletes at every caret position in %j", (value) => {
  for (let at = 0; at <= value.length; at++)
    for (const key of ["x", "`", " ", undefined]) {
      if (!key && !at) continue;
      const { field, change, unmount } = editable(value);
      const { node, offset } = placeCaret(field, at);
      let expected = value.slice(0, at) + (key ?? "") + value.slice(at);
      if (key) {
        node.insertData(offset, key);
        window.getSelection()!.collapse(node, offset + 1);
      } else {
        node.deleteData(offset - 1, 1);
        expected = value.slice(0, at - 1) + value.slice(at);
      }
      fireEvent.input(field, {
        inputType: key ? "insertText" : "deleteContentBackward",
        data: key,
      });
      expect(change).toHaveBeenLastCalledWith(expected);
      expect(field.textContent).toBe(expected);
      expect(caretOffset(field)).toBe(key ? at + 1 : at - 1);
      field.blur();
      // The edited field shows the same code as a field opened with the new text.
      const { container } = render(<RichTextView value={expected} />);
      expect(field.querySelectorAll(".ed-code")).toHaveLength(
        container.querySelectorAll("code").length,
      );
      unmount();
    }
});

it.each(samples)("pastes and adds a line at every caret position in %j", (value) => {
  for (let at = 0; at <= value.length; at++)
    for (const text of ["`p`", "\n"]) {
      const { field, change, unmount } = editable(value);
      placeCaret(field, at);
      if (text === "\n") fireEvent.keyDown(field, { key: "Enter" });
      else fireEvent.paste(field, { clipboardData: { getData: () => text } });
      const expected = value.slice(0, at) + text + value.slice(at);
      expect(change).toHaveBeenLastCalledWith(expected);
      expect(field.textContent).toBe(expected);
      expect(caretOffset(field)).toBe(at + text.length);
      unmount();
    }
});

it("restores backticks on undo and accepts a rewrite that adds code", () => {
  const { field, rerender, change } = editable("Use `a` now");
  const show = (value: string) =>
    rerender(<RichTextField label="Question" value={value} onChange={change} />);
  const { node } = placeCaret(field, 7);
  node.deleteData(0, 1);
  fireEvent.input(field, { inputType: "deleteContentBackward" });
  expect(change).toHaveBeenLastCalledWith("Use `a now");
  expect(codeIn(field)).toEqual([]);
  show("Use `a now");
  show("Use `a` now");
  expect(codeIn(field)).toEqual(["`a`"]);
  show("Use `<main>` or `<nav>`");
  expect(field.textContent).toBe("Use `<main>` or `<nav>`");
  expect(codeIn(field)).toEqual(["`<main>`", "`<nav>`"]);
});

it("does not take focus when code changes in a field the author has left", () => {
  const field = (value: string) => (
    <>
      <RichTextField label="Question" value={value} onChange={vi.fn()} />
      <button type="button">Undo</button>
    </>
  );
  const { rerender } = render(field("Use `a`"));
  placeCaret(screen.getByRole("textbox"), 3);
  screen.getByRole("button", { name: "Undo" }).focus();
  rerender(field("Use `b`"));
  expect(screen.getByRole("button", { name: "Undo" })).toHaveFocus();
});

it("copies the backticks with the code and formats text inside it", () => {
  const { field, change } = editable("Use `abc` now");
  field.focus();
  const text = field.querySelector("code")!.childNodes[1]!;
  window.getSelection()!.setBaseAndExtent(text, 1, text, 2);
  fireEvent.keyDown(field, { ctrlKey: true, key: "b" });
  expect(change).toHaveBeenLastCalledWith("Use `a\\b1:bc` now");
  expect(codeIn(field)).toEqual(["`abc`"]);
  expect(window.getSelection()!.toString()).toBe("b");
  fireEvent.keyDown(field, { ctrlKey: true, key: "b" });
  expect(change).toHaveBeenLastCalledWith("Use `abc` now");
  window.getSelection()!.selectAllChildren(field);
  const setData = vi.fn();
  fireEvent.copy(field, { clipboardData: { setData } });
  expect(setData).toHaveBeenCalledWith("text/plain", "Use `abc` now");
});

it("keeps dollar signs in code instead of making an equation", () => {
  for (const text of ["`$a$`", "Print ``$a + b$`` now"]) {
    const { field, change, unmount } = editable("");
    field.focus();
    typeAt(field, text, text.lastIndexOf("$") + 1);
    expect(field.querySelector("[data-latex]")).toBeNull();
    expect(change).toHaveBeenLastCalledWith(text.replaceAll("$", "\\$"));
    unmount();
  }
});

it.each(["`a` ", "Press ` then ", "Press `` then `a` "])("makes an equation after %j", (prefix) => {
  const { field, change } = editable(prefix);
  const { node, offset } = placeCaret(field, prefix.length);
  node.insertData(offset, "$x$");
  window.getSelection()!.collapse(node, offset + 3);
  fireEvent.input(field, { inputType: "insertText", data: "$" });
  expect(field.querySelector("[data-latex]")).toHaveAttribute("data-latex", "x");
  expect(change).toHaveBeenLastCalledWith(prefix + "$x$");
});

it("keeps composed text visible and in place beside a code marker", () => {
  const { field, change } = editable("Use `a`");
  const { node, offset } = placeCaret(field, 7);
  node.insertData(offset, "か");
  window.getSelection()!.collapse(node, offset + 1);
  fireEvent.input(field, { inputType: "insertCompositionText", data: "か", isComposing: true });
  expect(node.isConnected).toBe(true);
  expect(node.parentElement?.closest(".ed-code")).toBeNull();
  expect(change).toHaveBeenLastCalledWith("Use `a`か");
  fireEvent.compositionEnd(field);
  expect(caretOffset(field)).toBe(8);
  field.blur();
  expect(codeIn(field)).toEqual(["`a`"]);
});

it("keeps browser undo nodes when Chrome copies styles from a replaced backtick", () => {
  const { field, change } = editable("Use `a` $x$");
  field.querySelector(".ed-code-mark")!.outerHTML =
    '<font color="#64748b"><span style="letter-spacing: -4.2px;">y</span></font>';
  const replaced = field.querySelector("font")!;
  fireEvent.input(field, { inputType: "insertText", data: "y" });
  expect(change).toHaveBeenLastCalledWith("Use ya` $x$");
  expect(field.contains(replaced)).toBe(true);
  expect(codeIn(field)).toEqual([]);
  expect(field.querySelector("[data-latex] [style]")).not.toBeNull();
});

it("preserves the browser's text node when typing completes a pair, even after refocusing", () => {
  const { field, change } = editable("Use `a now");
  const { node, offset } = placeCaret(field, 6);
  node.insertData(offset, "`");
  fireEvent.input(field, { inputType: "insertText", data: "`" });
  expect(field.firstChild).toBe(node);
  field.blur();
  expect(codeIn(field)).toEqual(["`a`"]);
  field.focus();
  expect(field.firstChild).toBe(node);
  node.deleteData(offset, 1);
  fireEvent.input(field, { inputType: "historyUndo" });
  expect(change).toHaveBeenLastCalledWith("Use `a now");
});

it("edits the original equation after a newly typed code pair is formatted on blur", () => {
  const { field, change } = editable("Use `a now $x$");
  const { node, offset } = placeCaret(field, 6);
  node.insertData(offset, "`");
  fireEvent.input(field, { inputType: "insertText", data: "`" });
  field.blur();
  fireEvent.click(screen.getByRole("button", { name: "Edit equation x" }));
  fireEvent.change(screen.getByLabelText("Equation in LaTeX"), { target: { value: "z" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(change).toHaveBeenLastCalledWith("Use `a` now $z$");
});

it("opens and pastes a thousand code spans without splitting live text", () => {
  const split = vi.spyOn(Text.prototype, "splitText");
  try {
    const value = "Use `a`. ".repeat(1000);
    const { field, change } = editable(value);
    expect(codeIn(field)).toHaveLength(1000);
    expect(change).not.toHaveBeenCalled();
    field.focus();
    window.getSelection()!.selectAllChildren(field);
    fireEvent.paste(field, { clipboardData: { getData: () => value } });
    expect(codeIn(field)).toHaveLength(1000);
    expect(change).toHaveBeenLastCalledWith(value);
    expect(split).not.toHaveBeenCalled();
  } finally {
    split.mockRestore();
  }
});

it("shows backticks as text in a field without equations", () => {
  render(<RichTextField label="Slide" equations={false} value="Use `a`" onChange={vi.fn()} />);
  expect(screen.getByRole("textbox").innerHTML).toBe("Use `a`");
});

describe("display equations", () => {
  const latex = "\\frac{3}{4} + x^2";
  const shown = "$$" + latex + "$$";
  const own = () => screen.getByRole("checkbox", { name: "Show on its own line" });
  function apply(value?: string) {
    if (value) fireEvent.change(screen.getByLabelText("Equation in LaTeX"), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  }
  function openAt(field: HTMLElement, node: Node, offset: number) {
    field.focus();
    window.getSelection()!.collapse(node, offset);
    fireEvent.keyDown(field, { altKey: true, key: "=" });
  }
  /** Inserts a display equation at the | in `marked`. */
  function insertAt(marked: string) {
    const at = marked.indexOf("|");
    const view = editable(marked.replace("|", ""));
    if (view.field.firstChild) {
      const { node, offset } = placeCaret(view.field, at);
      openAt(view.field, node, offset);
    } else openAt(view.field, view.field, 0);
    fireEvent.click(own());
    apply(latex);
    return view;
  }
  function type(field: HTMLElement, data: string) {
    const range = window.getSelection()!.getRangeAt(0);
    const text = document.createTextNode(data);
    range.insertNode(text);
    window.getSelection()!.collapse(text, data.length);
    fireEvent.input(field, { inputType: "insertText", data });
  }
  function saves(value: string) {
    const content = richTextToContent(value);
    expect(PortableContentSchema.safeParse(content).error).toBeUndefined();
    expect(richTextToContent(contentToRichText(content))).toEqual(content);
    return content.blocks.map((block) => block.type);
  }

  it.each([
    ["an empty field", "|", shown, ["blockMath"]],
    ["the end", "Simplify|", "Simplify\n" + shown, ["paragraph", "blockMath"]],
    ["the start", "|Simplify", shown + "\nSimplify", ["blockMath", "paragraph"]],
    [
      "the middle",
      "Simplify| fully.",
      "Simplify\n" + shown + "\n fully.",
      ["paragraph", "blockMath", "paragraph"],
    ],
    ["an empty last line", "Simplify\n|", "Simplify\n" + shown, ["paragraph", "blockMath"]],
    [
      "an empty line between lines",
      "One\n|\nTwo",
      "One\n" + shown + "\nTwo",
      ["paragraph", "blockMath", "paragraph"],
    ],
    [
      "the end of an earlier line",
      "One|\nTwo",
      "One\n" + shown + "\nTwo",
      ["paragraph", "blockMath", "paragraph"],
    ],
    [
      "the start of a later line",
      "One\n|Two",
      "One\n" + shown + "\nTwo",
      ["paragraph", "blockMath", "paragraph"],
    ],
    ["a line of spaces", "One\n  | ", "One\n" + shown, ["paragraph", "blockMath"]],
    ["the end of a list item", "- One|", "- One\n" + shown, ["unorderedList", "blockMath"]],
    ["an empty list item", "- One\n- |", "- One\n" + shown, ["unorderedList", "blockMath"]],
    ["an empty first list item", "1. |", shown, ["blockMath"]],
    ["the start of a list item", "- |One", shown + "\n- One", ["blockMath", "unorderedList"]],
    [
      "the middle of a list item",
      "1. One| two\n1. Three",
      "1. One\n" + shown + "\n two\n1. Three",
      ["orderedList", "blockMath", "paragraph", "orderedList"],
    ],
    [
      "the middle of inline code",
      "Use `a|b`",
      "Use `a\n" + shown + "\nb`",
      ["paragraph", "blockMath", "paragraph"],
    ],
  ])("gives an equation inserted at %s its own row", (_, marked, expected, blocks) => {
    const { field, change } = insertAt(marked);
    expect(change).toHaveBeenLastCalledWith(expected);
    expect(saves(expected)).toEqual(blocks);
    // The caret stays beside the equation.
    const { anchorNode, anchorOffset } = window.getSelection()!;
    expect(anchorNode).toBe(field);
    expect(field.childNodes[anchorOffset - 1]).toHaveAttribute("data-latex", latex);
  });

  it.each([true, false])("separates it from inline maths and other equations (before: %s)", (b) => {
    for (const other of ["$y$", "$$y$$"]) {
      const { field, change, unmount } = editable(other);
      openAt(field, field, b ? 0 : 1);
      fireEvent.click(own());
      apply(latex);
      const expected = b ? shown + "\n" + other : other + "\n" + shown;
      expect(change).toHaveBeenLastCalledWith(expected);
      saves(expected);
      unmount();
    }
  });

  it("splits bold and italic text around it", () => {
    const { field, change } = editable("Find \\bi8:the area now");
    const { node } = placeCaret(field, 8);
    openAt(field, node, 3);
    fireEvent.click(own());
    apply(latex);
    const expected = "Find \\bi3:the\n" + shown + "\n\\bi5: area now";
    expect(change).toHaveBeenLastCalledWith(expected);
    saves(expected);
    expect(field.querySelectorAll("strong em")).toHaveLength(2);
    expect(field.querySelector("strong [data-latex]")).toBeNull();
  });

  it("replaces a selection in the middle of a line", () => {
    const { field, change } = editable("Find old now");
    field.focus();
    window.getSelection()!.setBaseAndExtent(field.firstChild!, 5, field.firstChild!, 8);
    fireEvent.keyDown(field, { altKey: true, key: "=" });
    fireEvent.click(own());
    apply(latex);
    expect(change).toHaveBeenLastCalledWith("Find \n" + shown + "\n now");
  });

  it("uses the last caret position when opened from the toolbar", () => {
    const { field, change } = editable("Simplify fully.");
    placeCaret(field, 8);
    const button = screen.getByRole("button", { name: "Insert equation" });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(own());
    apply(latex);
    expect(change).toHaveBeenLastCalledWith("Simplify\n" + shown + "\n fully.");
  });

  it("converts an inline equation, reopens it without adding rows and converts it back", () => {
    const { field, change } = editable("Solve $x$ now");
    const open = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name: "Edit equation " + name }));
    open("x");
    fireEvent.click(own());
    apply();
    expect(change).toHaveBeenLastCalledWith("Solve \n$$x$$\n now");
    saves(change.mock.lastCall![0]);
    open("x");
    expect(own()).toBeChecked();
    apply(latex);
    expect(change).toHaveBeenLastCalledWith("Solve \n" + shown + "\n now");
    open(latex);
    fireEvent.click(own());
    apply();
    expect(change).toHaveBeenLastCalledWith("Solve \n$" + latex + "$\n now");
    saves(change.mock.lastCall![0]);
    expect(field.querySelectorAll("[data-latex]")).toHaveLength(1);
  });

  it.each([
    ["Simplify|", "Simplify"],
    ["|Simplify", "Simplify"],
    ["Simplify| fully.", "Simplify\n fully."],
    ["|", ""],
  ])("leaves no empty row when an equation inserted at %j is removed", (marked, expected) => {
    const { change } = insertAt(marked);
    fireEvent.click(screen.getByRole("button", { name: "Edit equation " + latex }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(change).toHaveBeenLastCalledWith(expected);
  });

  it("starts a new row for text typed after a new equation", () => {
    const { field, change } = insertAt("Simplify|");
    // Chromium needs this placeholder to type after the equation.
    expect(field.lastChild).toBeInstanceOf(HTMLBRElement);
    type(field, "f");
    expect(change).toHaveBeenLastCalledWith("Simplify\n" + shown + "\nf");
    type(field, "ully");
    const expected = "Simplify\n" + shown + "\nfully";
    expect(change).toHaveBeenLastCalledWith(expected);
    expect(caretOffset(field)).toBe(field.textContent!.length);
    saves(expected);
  });

  it("adds an equation on the last line of a field that was never focused", () => {
    for (const value of ["Simplify\n", "Simplify\n$$y$$"]) {
      const { change, unmount } = editable(value);
      fireEvent.click(screen.getByRole("button", { name: "Insert equation" }));
      fireEvent.click(own());
      apply(latex);
      expect(change).toHaveBeenLastCalledWith(value + (value.endsWith("\n") ? "" : "\n") + shown);
      unmount();
    }
  });

  it("starts a new row for text composed before an equation", () => {
    const { field, change } = editable(shown);
    const text = document.createTextNode("か");
    field.focus();
    field.prepend(text);
    window.getSelection()!.collapse(text, 1);
    fireEvent.input(field, { inputType: "insertCompositionText", data: "か", isComposing: true });
    expect(field.childNodes[1]).toHaveAttribute("data-latex");
    fireEvent.compositionEnd(field);
    expect(change).toHaveBeenLastCalledWith("か\n" + shown);
    expect(window.getSelection()!.anchorNode).toBe(text);
  });

  it.each([
    ["Backspace", "deleteContentBackward", 2],
    ["Delete", "deleteContentForward", 0],
  ])("keeps rows apart on %s, then removes the equation", (key, inputType, index) => {
    const { field, change } = editable("One\n" + shown + "\nTwo");
    field.focus();
    const text = field.childNodes[index] as Text;
    const at = index ? 0 : 3;
    text.deleteData(at, 1);
    window.getSelection()!.collapse(text, at);
    fireEvent.input(field, { inputType });
    expect(change).toHaveBeenLastCalledWith("One\n" + shown + "\nTwo");
    expect(fireEvent.keyDown(field, { key })).toBe(false);
    expect(change).toHaveBeenLastCalledWith("One\nTwo");
  });

  function pasteAt(marked: string, pasted: string) {
    const view = editable(marked.replace("|", ""));
    placeCaret(view.field, parseRichText(marked)[0]!.text.indexOf("|"));
    fireEvent.paste(view.field, {
      clipboardData: { types: ["application/x-paperforge-richtext"], getData: () => pasted },
    });
    return view;
  }

  it.each([
    ["- |One\n- Two", "$$x$$\n$$y$$", "$$x$$\n$$y$$\n- One\n- Two"],
    ["1. |One\n1. Two", "$$x$$\n$$y$$", "$$x$$\n$$y$$\n1. One\n1. Two"],
    ["1. |One\n2. Two", "$$x$$\n$$y$$\n$$z$$", "$$x$$\n$$y$$\n$$z$$\n1. One\n2. Two"],
    ["- |One", "$$x$$\nNew ", "$$x$$\n- New One"],
    ["- |One", "$$x$$\n- New\n", "$$x$$\n- New\n- One"],
    ["- |One", "$$x$$\n- New ", "$$x$$\n- New One"],
    ["- |", "$$x$$\n$$y$$", "$$x$$\n$$y$$"],
    ["- |One", "\n$$x$$\n", "$$x$$\n- One"],
  ])("keeps the list item at %j when %j is pasted", (marked, pasted, expected) => {
    const { change } = pasteAt(marked, pasted);
    expect(change).toHaveBeenLastCalledWith(expected);
    saves(expected);
  });

  it.each(
    ["b", "j", "bi"].flatMap((mark) => [
      [mark, "- ", "- Two"],
      [mark, "1. ", "2. Two"],
    ]),
  )("keeps a \\%s item in its %j list when text follows a pasted equation", (mark, marker, two) => {
    const { field, change } = editable(marker + "\\" + mark + "3:One\n" + two);
    field.focus();
    const one = document.createTreeWalker(field.querySelector("strong,em")!, NodeFilter.SHOW_TEXT);
    window.getSelection()!.collapse(one.nextNode(), 0);
    fireEvent.paste(field, {
      clipboardData: {
        types: ["application/x-paperforge-richtext"],
        getData: () => "$$x$$\nNew ",
      },
    });
    const expected = "$$x$$\n" + marker + "\\" + mark + "7:New One\n" + two;
    expect(change).toHaveBeenLastCalledWith(expected);
    expect(saves(expected).slice(0, 2)).toEqual([
      "blockMath",
      marker === "- " ? "unorderedList" : "orderedList",
    ]);
  });

  it("keeps a list item that starts with inline code when a pasted line ends before it", () => {
    const { field, change } = editable("- `a b`\n- Two");
    field.focus();
    window.getSelection()!.collapse(field.querySelector("code .ed-code-mark")!.firstChild, 0);
    fireEvent.paste(field, {
      clipboardData: {
        types: ["application/x-paperforge-richtext"],
        getData: () => "$$x$$\nNew\n",
      },
    });
    const expected = "$$x$$\nNew\n- `a b`\n- Two";
    expect(change).toHaveBeenLastCalledWith(expected);
    saves(expected);
    field.blur();
    expect(codeIn(field)).toEqual(["`a b`"]);
  });

  it.each(["b", "j", "bi"])("keeps the caret after a mixed paste into \\%s text", (mark) => {
    const { field, change } = editable("\\" + mark + "2:AB");
    placeCaret(field, 1);
    fireEvent.paste(field, {
      clipboardData: {
        types: ["application/x-paperforge-richtext"],
        getData: () => "C\n$$x$$\nD",
      },
    });
    const run = (text: string) => "\\" + mark + text.length + ":" + text;
    expect(change).toHaveBeenLastCalledWith(run("AC") + "\n$$x$$\n" + run("DB"));
    type(field, "!");
    expect(change).toHaveBeenLastCalledWith(run("AC") + "\n$$x$$\n" + run("D!B"));
    saves(change.mock.lastCall![0]);
  });

  it.each([
    ["trailing", "\\b6:Solve ", 5, "\\b5:Solve\n" + shown],
    ["leading", "\\j6: Solve", 1, shown + "\n\\j5:Solve"],
    ["separate", "Solve\\bi1: ", 5, "Solve\n" + shown],
    ["list", "- \\b4: One", 3, shown + "\n- \\b3:One"],
  ])("drops %s formatted whitespace beside an equation", (_, value, at, expected) => {
    const { field, change } = editable(value);
    const { node, offset } = placeCaret(field, at);
    openAt(field, node, offset);
    fireEvent.click(own());
    apply(latex);
    expect(change).toHaveBeenLastCalledWith(expected);
    saves(expected);
  });

  it("puts plain line breaks between equations pasted into bold text", () => {
    const { field, change } = editable("\\b2:AB");
    placeCaret(field, 1);
    fireEvent.paste(field, {
      clipboardData: {
        types: ["application/x-paperforge-richtext"],
        getData: () => "$$x$$\n$$y$$",
      },
    });
    const expected = "\\b1:A\n$$x$$\n$$y$$\n\\b1:B";
    expect(change).toHaveBeenLastCalledWith(expected);
    saves(expected);
  });

  it.each([
    ["- One|\n\n- Two", "- One\n" + shown + "\n- Two"],
    ["- One\n\n|- Two", "- One\n" + shown + "\n- Two"],
    ["1. One\n\n1. |Two", "1. One\n" + shown + "\n1. Two"],
    ["1. O|ne\n\n1. Two", "1. O\n" + shown + "\nne\n1. Two"],
    ["- One\n\n- T|wo", "- One\n\n- T\n" + shown + "\nwo"],
    ["One\n\n|", "One\n" + shown],
    ["\n\n|", shown],
    ["Use `a|\nb`", "Use `a\n" + shown + "\nb`"],
  ])("leaves no empty row beside an equation inserted at %j", (marked, expected) => {
    const { change } = insertAt(marked);
    expect(change).toHaveBeenLastCalledWith(expected);
    saves(expected);
  });

  it("gives a pasted equation its own row", () => {
    const { field, change } = editable("Simplify fully.");
    placeCaret(field, 8);
    fireEvent.paste(field, {
      clipboardData: { types: ["application/x-paperforge-richtext"], getData: () => shown },
    });
    expect(change).toHaveBeenLastCalledWith("Simplify\n" + shown + "\n fully.");
  });
});
