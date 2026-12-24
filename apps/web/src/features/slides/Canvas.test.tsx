import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { slidePresentation } from "@paperforge/shared";
import type { SlideDoc } from "../../lib/workspace";
import { Canvas } from "./Canvas";
import { previewSlide } from "./deck";

const base = { id: crypto.randomUUID(), title: "Seed journeys", sourceReferences: [] };
const content: SlideDoc = { ...base, layout: "titleAndContent", body: "Watch the seeds" };
const columns: SlideDoc = {
  ...base,
  layout: "twoColumn",
  leftColumn: { content: "Wind" },
  rightColumn: { content: "Water" },
};
function open(initial: SlideDoc, readOnly = false) {
  let current = initial;
  function Test() {
    const [slide, set] = useState(initial);
    return (
      <Canvas
        slide={slide}
        readOnly={readOnly}
        theme="deep-navy"
        replace={(next) => {
          current = next;
          set(next);
        }}
      />
    );
  }
  render(<Test />);
  return () => previewSlide(current);
}
function focus(name: string) {
  const el = screen.getByRole("textbox", { name });
  act(() => el.focus());
  const range = new Range();
  range.selectNodeContents(el);
  range.collapse(false);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  return el;
}
function type(el: HTMLElement, data: string) {
  fireEvent(
    el,
    new InputEvent("beforeinput", {
      inputType: "insertText",
      data,
      cancelable: true,
      bubbles: true,
    }),
  );
}
function paste(el: HTMLElement, plain: string, html = "") {
  fireEvent.paste(el, {
    clipboardData: { getData: (type: string) => (type === "text/html" ? html : plain) },
  });
}

it.each([
  [{ ...base, layout: "title" }, []],
  [{ ...base, layout: "sectionDivider" }, []],
  [content, ["Slide body"]],
  [columns, ["Left heading", "Left column", "Right heading", "Right column"]],
] as [SlideDoc, string[]][])(
  "edits each labelled field on the slide in $0.layout",
  (slide, extra) => {
    const read = open(slide);
    for (const label of ["Slide title", "Subtitle", ...extra]) {
      const el = focus(label);
      expect(el.closest("article")).toBeTruthy();
      expect(el).toHaveAttribute("contenteditable", "true");
      expect(el).toHaveFocus();
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
      const geometry = el.getAttribute("style");
      fireEvent.keyDown(el, { key: "Escape" });
      expect(el).not.toHaveFocus();
      expect(el.getAttribute("style")).toBe(geometry);
      focus(label);
      type(el, "xyz");
      expect(el).toHaveTextContent("xyz");
      expect(JSON.stringify(read())).toContain("xyz");
    }
  },
);

it("uses measured line breaks and keeps neighbouring fields visible while typing", () => {
  const slide = {
    ...columns,
    leftColumn: { heading: "Wind", content: "A maple seed spins. ".repeat(6) },
  };
  const read = open(slide);
  const el = focus("Left column");
  type(el, "Another sentence.");
  const [page] = slidePresentation.layout(read(), "deep-navy");
  const left = page!.areas.find((a) => a.role === "leftColumn")!;
  expect(Array.from(el.children, (line) => line.textContent)).toEqual(
    left.paragraphs[1]!.lines.map((line) => line.map((run) => run.text).join("")),
  );
  expect(el.style.fontSize).toContain("cqw");
  expect(el.style.fontFamily).toContain("Segoe UI");
  expect(screen.getByLabelText("Right column")).toHaveTextContent("Water");
});

it("keeps empty hints out of saved content and the read-only view", () => {
  const read = open(columns);
  for (const label of ["Subtitle", "Left heading", "Right heading"]) {
    expect(screen.getByLabelText(label)).toHaveAttribute("data-placeholder", label);
    expect(JSON.stringify(read())).not.toContain(label);
  }
});

it("leaves the original and preview free of editable fields and placeholders", () => {
  open(columns, true);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(document.querySelector("[data-placeholder]")).toBeNull();
});

it("records a valid title and selects it for replacement when cleared", () => {
  const read = open(content);
  const el = focus("Slide title");
  window.getSelection()!.selectAllChildren(el);
  fireEvent.keyDown(el, { key: "Backspace" });
  expect(screen.getByRole("status")).toHaveTextContent("title is required");
  expect(read().title).toBe("Untitled");
  expect(el.textContent).toBe(read().title);
  type(el, "Replacement");
  fireEvent.keyDown(el, { key: "Escape" });
  expect(el).toHaveTextContent("Replacement");
  expect(read().title).toBe("Replacement");
});

it.each([
  ["Bulleted list", "unorderedList"],
  ["Numbered list", "orderedList"],
])("adds a %s and edits real items without markers", (label, kind) => {
  const read = open(content);
  const el = focus("Slide body");
  fireEvent.click(screen.getByRole("button", { name: label }));
  fireEvent.keyDown(el, { key: "Enter" });
  type(el, "Second");
  fireEvent.keyDown(el, { key: "Enter" });
  fireEvent.keyDown(el, { key: "Backspace" });
  expect(el.textContent).toBe(content.body + "Second");
  expect(read()).toMatchObject({
    body: {
      blocks: [
        {
          type: kind,
          items: [{ inlines: [{ text: content.body }] }, { inlines: [{ text: "Second" }] }],
        },
      ],
    },
  });
});

it("preserves allowed pasted marks, lists and literal dollar signs and falls back to complete plain text", () => {
  const read = open(content);
  const el = focus("Slide body");
  window.getSelection()!.selectAllChildren(el);
  paste(el, "$5\n$7", "<ol><li><b>$5</b></li><li><a href='#'><i>$7</i></a></li></ol>");
  expect(read()).toMatchObject({
    body: {
      blocks: [
        {
          type: "orderedList",
          items: [
            { inlines: [{ text: "$5", marks: ["bold"] }] },
            { inlines: [{ text: "$7", marks: ["italic"] }] },
          ],
        },
      ],
    },
  });
  expect(el.querySelector("a")).toBeNull();
  paste(el, " more words", "<b>more</b>");
  expect(el.textContent).toContain("$7 more words");
});

it("commits composed text once and keeps bold and italic shortcuts", () => {
  const read = open(content);
  const el = focus("Slide body");
  fireEvent.compositionStart(el);
  fireEvent.keyDown(el, { key: "Enter", isComposing: true });
  fireEvent.compositionEnd(el, { data: "風" });
  window.getSelection()!.selectAllChildren(el);
  fireEvent.keyDown(el, { key: "b", ctrlKey: true });
  fireEvent.keyDown(el, { key: "i", metaKey: true });
  expect(read()).toMatchObject({
    body: { blocks: [{ inlines: [{ text: content.body + "風", marks: ["bold", "italic"] }] }] },
  });
});

it("keeps the focused editor and its insertion point when typing flows to another page", () => {
  const read = open(content);
  const el = focus("Slide body");
  const long = " branch".repeat(300);
  paste(el, long);
  expect(screen.getByRole("status")).toHaveTextContent(/PPTX page [2-9] of/);
  expect(el).toHaveFocus();
  type(el, "!");
  expect(read()).toMatchObject({
    body: { blocks: [{ inlines: [{ text: content.body + long + "!" }] }] },
  });
});

it("scrolls the focused field into the visible region for a small viewport", () => {
  open(content);
  const el = screen.getByLabelText("Slide body");
  el.scrollIntoView = vi.fn();
  focus("Slide body");
  expect(el.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
});

it.each(["Backspace", "Delete", "Enter"])("snaps a stale offset before %s", (key) => {
  const read = open({ ...content, body: "A🍁BCD" });
  const el = focus("Slide body");
  window.getSelection()!.collapse(el.firstChild!.firstChild!, 2);
  fireEvent.keyDown(el, { key });
  expect(el.textContent).toBe(key === "Backspace" ? "🍁BCD" : key === "Delete" ? "ABCD" : "A🍁BCD");
  if (key === "Enter")
    expect(read()).toMatchObject({
      body: { blocks: [{ inlines: [{ text: "A" }] }, { inlines: [{ text: "🍁BCD" }] }] },
    });
});

it("keeps whole graphemes in native replacement input", () => {
  open({ ...content, body: "A🍁BCD" });
  const el = focus("Slide body");
  el.firstChild!.textContent = "A🍂BCD";
  fireEvent.input(el);
  expect(el.textContent).toBe("A🍂BCD");
});

it.each(["copy", "cut"] as const)("round trips model paragraphs and list items on %s", (action) => {
  const long = "A maple seed spins. ".repeat(5);
  const read = open({ ...content, body: long + "\n1. One\n1. Two\n1. Three" });
  const original = read();
  const el = focus("Slide body");
  window.getSelection()!.selectAllChildren(el);
  const data = new Map<string, string>();
  fireEvent[action](el, {
    clipboardData: { setData: (type: string, value: string) => data.set(type, value) },
  });
  expect(data.get("text/plain")).toBe(long + "\n1. One\n2. Two\n3. Three");
  expect(data.get("text/html")).toContain("<ol><li>One</li><li>Two</li><li>Three</li></ol>");
  if (action === "cut") expect(el.textContent).toBe("");
  paste(el, data.get("text/plain")!, data.get("text/html")!);
  expect(read()).toEqual(original);
});

it("counts expanded tabs before restoring the pasted selection", () => {
  open(content);
  const el = focus("Slide body");
  paste(el, "A\tB", "<b>A\tB</b>");
  type(el, "!");
  expect(el.textContent).toBe("Watch the seedsA    B!");
});

it("keeps the text selection while keyboard focus visits formatting controls", () => {
  open(content);
  const el = focus("Slide body");
  const node = el.firstChild!.firstChild!;
  window.getSelection()!.setBaseAndExtent(node, 0, node, 5);
  const bold = screen.getByRole("button", { name: "Bold" });
  act(() => bold.focus());
  expect(bold).toHaveFocus();
  window.getSelection()!.removeAllRanges();
  fireEvent.click(bold);
  expect(el).toHaveFocus();
  expect(el.querySelector("strong")?.textContent).toBe("Watch");
  expect(window.getSelection()!.toString()).toBe("Watch");
});

it("reveals a caret below the keyboard after typing and leaves visible lines alone", () => {
  open(content);
  const el = focus("Slide body");
  const scroll = vi.fn();
  el.scrollIntoView = scroll;
  vi.stubGlobal("visualViewport", {
    height: 422,
    offsetTop: 0,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  const saved = Range.prototype.getBoundingClientRect;
  try {
    Range.prototype.getBoundingClientRect = () => new DOMRect(10, 390, 1, 12);
    type(el, "a");
    expect(scroll).not.toHaveBeenCalled();
    Range.prototype.getBoundingClientRect = () => new DOMRect(10, 430, 1, 12);
    type(el, "b");
    expect(scroll).toHaveBeenCalledOnce();
  } finally {
    Range.prototype.getBoundingClientRect = saved;
    vi.unstubAllGlobals();
  }
});
