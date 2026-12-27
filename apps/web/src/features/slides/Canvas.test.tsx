import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { slidePresentation, SlideSchema } from "@paperforge/shared";
import type { SlideDoc } from "../../lib/workspace";
import { handleHoles } from "./BoxFrame";
import { Canvas } from "./Canvas";
import { previewSlide } from "./deck";
import { copyRows, pasteRows, plainRow, rowsOf, serialize, spliceRows, text } from "./slideEditing";
import slideStyles from "./slideText.css?raw";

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
        update={(change) => {
          current = change(current);
          set(current);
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
  {
    slide: { ...base, layout: "title" },
    fields: [
      ["Slide title", " across the sea", "title", "Seed journeys across the sea"],
      ["Subtitle", "A classroom guide", "subtitle", "A classroom guide"],
    ],
  },
  {
    slide: content,
    fields: [["Slide body", " drift", "body.blocks.0.inlines.0.text", "Watch the seeds drift"]],
  },
  {
    slide: columns,
    fields: [
      ["Left heading", "In the air", "leftColumn.heading", "In the air"],
      [
        "Left column",
        " carries seeds",
        "leftColumn.content.blocks.0.inlines.0.text",
        "Wind carries seeds",
      ],
      ["Right heading", "In the stream", "rightColumn.heading", "In the stream"],
      [
        "Right column",
        " spreads them",
        "rightColumn.content.blocks.0.inlines.0.text",
        "Water spreads them",
      ],
    ],
  },
] satisfies { slide: SlideDoc; fields: [string, string, string, string][] }[])(
  "edits each labelled field on the slide in $slide.layout",
  ({ slide, fields }) => {
    const read = open(slide);
    for (const [label, value, path, saved] of fields) {
      const el = focus(label);
      if (label === "Slide title") {
        expect(el.closest("article")).toBeTruthy();
        expect(el).toHaveFocus();
        const geometry = () => [el.style.left, el.style.top, el.style.width, el.style.fontSize];
        const focused = geometry();
        fireEvent.keyDown(el, { key: "Escape" });
        expect(el).not.toHaveFocus();
        expect(geometry()).toEqual(focused);
        focus(label);
      }
      type(el, value);
      expect(el).toHaveTextContent(saved);
      expect(read()).toHaveProperty(path, saved);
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

it("lets a visual lead a content slide, with a hint where text can go", () => {
  const read = open({
    ...content,
    body: "",
    visual: {
      kind: "chart",
      chartType: "bar",
      categories: ["Tin", "Zinc"],
      series: [{ name: "Lanterns", values: [4, 7] }],
    },
  });
  const box = (name: string) => {
    const { left, top, width } = screen.getByLabelText(name).style;
    return [left, top, width].map(parseFloat) as [number, number, number];
  };
  expect(SlideSchema.parse(read())).toMatchObject({ body: { blocks: [] } });
  expect(screen.getByLabelText("Slide body")).toHaveAttribute("data-placeholder");
  const [visual] = slidePresentation.layout(read(), "deep-navy").map((page) => page.visual!);
  // Both hints share the row between the title and the chart without touching.
  const [subtitle, body] = [box("Subtitle"), box("Slide body")];
  expect(body[1]).toBe(subtitle[1]);
  expect(subtitle[0] + subtitle[2]).toBeLessThanOrEqual(body[0] + 0.01);
  expect(body[1]).toBeLessThan((visual!.y / slidePresentation.height) * 100);

  type(focus("Slide body"), "Lanterns glow");
  expect(JSON.stringify(read())).toContain("Lanterns glow");
  expect(screen.getByLabelText("Slide body")).toHaveFocus();
});

const chart = {
  kind: "chart" as const,
  chartType: "bar" as const,
  categories: ["Tin", "Zinc"],
  series: [{ name: "Lanterns", values: [4, 7] }],
};

it("keeps a blank line beside a visual on the canvas so Backspace removes it", () => {
  const read = open({ ...content, body: "", visual: chart });
  const el = focus("Slide body");
  fireEvent.keyDown(el, { key: "Enter" });
  expect(el.children).toHaveLength(2);
  // Blank lines never reach the saved slide.
  expect(SlideSchema.parse(read())).toMatchObject({ body: { blocks: [] } });
  fireEvent.keyDown(el, { key: "Backspace" });
  expect(screen.getByLabelText("Slide body").children).toHaveLength(1);
  expect(screen.getByLabelText("Slide body")).toHaveFocus();
});

it.each([
  ["a content slide", content, ["Slide title", "Slide body"], ["Subtitle"]],
  [
    "a content slide with a visual",
    { ...content, visual: chart },
    ["Slide title"],
    ["Subtitle", "Slide body"],
  ],
  [
    "a comparison",
    columns,
    ["Slide title", "Left column", "Right column"],
    ["Subtitle", "Left heading", "Right heading"],
  ],
  [
    "a callout",
    { ...base, layout: "callout", statement: "Seeds travel" },
    ["Slide title", "Callout statement"],
    ["Subtitle", "Explanation"],
  ],
] as [string, SlideDoc, string[], string[]][])(
  "marks only the text %s can't be saved without as required",
  (_, slide, required, optional) => {
    open(slide);
    for (const name of required)
      expect(screen.getByLabelText(name)).toHaveAttribute("aria-required", "true");
    for (const name of optional)
      expect(screen.getByLabelText(name)).toHaveAttribute("aria-required", "false");
  },
);

it("keeps optional hints clear of the title and body without moving them on focus", () => {
  open(content);
  const subtitle = screen.getByLabelText("Subtitle");
  const initial = subtitle.style.cssText;
  const title = focus("Slide title");
  expect(title.closest("article")?.matches(":focus-within")).toBe(true);
  expect(subtitle).toHaveAttribute("data-placeholder", "Subtitle");
  const bottom = (el: HTMLElement) =>
    parseFloat(el.style.top) + parseFloat(el.style.fontSize) * parseFloat(el.style.lineHeight);
  expect(parseFloat(subtitle.style.top)).toBeGreaterThan(bottom(title));
  expect(bottom(subtitle)).toBeLessThan(parseFloat(screen.getByLabelText("Slide body").style.top));
  act(() => subtitle.focus());
  expect(subtitle).toHaveFocus();
  expect(subtitle.style.cssText).toBe(initial);
});

it("drops a toolbar selection when focus leaves the controls", () => {
  open({ ...content, body: "Alpha Bravo" });
  const input = focus("Slide body");
  const node = input.firstChild!.firstChild!;
  window.getSelection()!.setBaseAndExtent(node, 0, node, 5);
  fireEvent.keyDown(input, { key: "Tab" });
  act(() => screen.getByLabelText("Slide title").focus());
  act(() => input.focus());
  window.getSelection()!.setBaseAndExtent(node, 6, node, 11);
  fireEvent.click(screen.getByRole("button", { name: "Bold" }));
  expect(input.querySelector("strong")?.textContent).toBe("Bravo");
});

it("pastes a cut ending at the next item without losing its break or numbering", () => {
  const read = open({ ...content, body: "1. Alpha\n1. Bravo\n1. Charlie\n1. Delta" });
  const original = read();
  const input = focus("Slide body");
  window
    .getSelection()!
    .setBaseAndExtent(input.children[0]!.firstChild!, 0, input.children[2]!.firstChild!, 0);
  const data = new Map<string, string>();
  fireEvent.cut(input, { clipboardData: { setData: (k: string, v: string) => data.set(k, v) } });
  expect(input.textContent).toBe("CharlieDelta");
  paste(input, data.get("text/plain")!, data.get("text/html")!);
  expect(read()).toEqual(original);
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

it("round trips arbitrary cuts across paragraphs, marks, soft wraps and list boundaries", () => {
  const source = rowsOf(
    [
      "Wind and water. ".repeat(6) + "\\b5:Alpha\\j5:Bravo",
      "1. Alpha",
      "1. Bravo",
      "1. Charlie",
      "1. Delta",
      "Summary",
      "- Float",
      "- \\bi4:Spin",
      "- Drift",
      "1. \\b7:1. Seed",
      "1. Soil",
      "",
      "1. Rain",
      "1. Sun",
      "Growth",
    ].join("\n"),
    true,
  );
  const original = serialize(source, true);
  const length = source.map(text).join("\n").length;
  let seed = 79;
  function offset() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % (length + 1);
  }
  const data = new Map<string, string>();
  const clipboard = {
    setData: (key: string, value: string) => data.set(key, value),
    getData: (key: string) => data.get(key) ?? "",
  };
  for (let i = 0; i < 500; i++) {
    const a = offset(),
      b = offset();
    const start = Math.min(a, b),
      end = Math.max(a, b);
    if (start === end) continue;
    copyRows(clipboard, source, { start, end });
    const cut = rowsOf(serialize(spliceRows(source, { start, end }, [plainRow("")]), true), true);
    const pasted = spliceRows(cut, { start, end: start }, pasteRows(clipboard, true));
    expect(serialize(pasted, true), `cut ${start}..${end}`).toBe(original);
  }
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

it.each([
  [content, "Slide title", "title"],
  [{ ...content, subtitle: "How seeds fly" }, "Subtitle", "subtitle"],
  [content, "Slide body", "body"],
  [columns, "Left column", "leftColumn"],
  [columns, "Right column", "rightColumn"],
] as const)("keeps caret keys separate from frame keys for %s %s", (slide, label, role) => {
  const read = open(slide);
  const initial = slidePresentation.pageBoxes(slidePresentation.layout(read(), "deep-navy")[0]!)[
    role
  ]!;
  const el = focus(label);
  fireEvent.keyDown(el, { key: "ArrowRight" });
  expect(read().boxes).toBeUndefined();
  const frame = screen.getByRole("button", { name: "Move " + label });
  act(() => frame.focus());
  fireEvent.keyDown(frame, { key: "ArrowRight" });
  fireEvent.keyDown(frame, { key: "ArrowLeft", shiftKey: true });
  expect(read().boxes).toEqual({
    [role]: {
      ...initial,
      height: expect.closeTo(initial.height, 1),
      x: initial.x + 4,
      width: initial.width - 4,
    },
  });
  expect(screen.getByText(/Position .* Width .*height .*points/)).toBeInTheDocument();
  fireEvent.keyDown(frame, { key: "Enter" });
  expect(el).toHaveFocus();
});

it("removes an override after nudging the frame back to its automatic position", () => {
  const read = open(content);
  const frame = screen.getByRole("button", { name: "Move Slide body" });
  fireEvent.keyDown(frame, { key: "ArrowRight" });
  fireEvent.keyDown(frame, { key: "ArrowLeft" });
  expect(read().boxes).toBeUndefined();
});

it("previews a scaled drag, cancels with Escape and commits the final rectangle on release", () => {
  const read = open(content);
  const frame = screen.getByRole("button", { name: "Move Slide title" });
  const article = frame.closest("article")!;
  vi.spyOn(article, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 480, 270));
  const parent = frame.parentElement!;
  parent.setPointerCapture = vi.fn();
  function drag() {
    fireEvent.pointerDown(frame, { clientX: 10, clientY: 10, pointerId: 1, button: 0 });
    fireEvent.pointerMove(parent, { clientX: 19, clientY: 15, pointerId: 1, altKey: true });
    fireEvent.pointerMove(parent, { clientX: 20, clientY: 16, pointerId: 1, altKey: true });
  }
  drag();
  expect(parseFloat(parent.style.left)).toBeCloseTo(80 / 9.6);
  expect(read().boxes).toBeUndefined();
  fireEvent.keyDown(frame, { key: "Escape" });
  fireEvent.pointerUp(parent, { pointerId: 1 });
  expect(read().boxes).toBeUndefined();
  drag();
  fireEvent.pointerUp(parent, { pointerId: 1 });
  expect(read().boxes?.title).toMatchObject({ x: 80, y: 49 });
  const handle = screen.getByRole("button", { name: "Resize Slide title se" });
  fireEvent.pointerDown(handle, { clientX: 50, clientY: 50, pointerId: 2, button: 0 });
  fireEvent.pointerMove(parent, { clientX: 30, clientY: 58, pointerId: 2, altKey: true });
  fireEvent.pointerUp(parent, { pointerId: 2 });
  expect(read().boxes?.title).toMatchObject({ width: 800, height: 116 });
});

it("follows a resizing column back to its last page and saves the final pointer position", () => {
  const read = open({
    ...columns,
    leftColumn: { content: "A seed floats over the field. ".repeat(3) },
    rightColumn: { content: "More seeds follow. ".repeat(55) },
    boxes: { leftColumn: { x: 70, y: 140, width: 195, height: 42 } },
  });
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  const frame = screen.getByRole("button", { name: "Move Left column" });
  act(() => frame.focus());
  const parent = frame.parentElement!;
  vi.spyOn(frame.closest("article")!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 960, 540),
  );
  parent.setPointerCapture = vi.fn();
  const handle = screen.getByRole("button", { name: "Resize Left column se" });
  fireEvent.pointerDown(handle, { clientX: 10, clientY: 10, pointerId: 1, button: 0 });
  fireEvent.pointerMove(parent, { clientX: 210, clientY: 260, pointerId: 1, altKey: true });
  expect(screen.getByText(/PPTX page 1 of/)).toBeInTheDocument();
  expect(handle).toHaveFocus();
  fireEvent.pointerMove(parent, { clientX: 222, clientY: 270, pointerId: 1, altKey: true });
  fireEvent.pointerUp(parent, { pointerId: 1 });
  expect(read().boxes?.leftColumn).toEqual({ x: 70, y: 140, width: 407, height: 302 });
  expect(screen.getByText(/PPTX page 1 of/)).toBeInTheDocument();
});

it("offers a drag point outside the slide even when text covers every edge", () => {
  const read = open({
    ...content,
    boxes: {
      title: { x: 100, y: 110, width: 144, height: 48 },
      body: { x: 50, y: 80, width: 400, height: 250 },
    },
    body: "Lines of text. ".repeat(26),
  });
  const frame = screen.getByRole("button", { name: "Move Slide title" });
  act(() => frame.focus());
  const article = frame.closest("article")!;
  const grip = screen.getByTitle("Drag to move Slide title");
  expect(article).not.toContainElement(grip);
  vi.spyOn(article, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  const parent = frame.parentElement!;
  parent.setPointerCapture = vi.fn();
  fireEvent.pointerDown(grip, { clientX: 10, clientY: 10, pointerId: 1, button: 0 });
  fireEvent.pointerMove(parent, { clientX: 30, clientY: 40, pointerId: 1, altKey: true });
  fireEvent.pointerUp(parent, { pointerId: 1 });
  expect(read().boxes?.title).toMatchObject({ x: 120, y: 140 });
});

it.each([
  [
    "a raised column",
    { ...columns, boxes: { rightColumn: { x: 500, y: 108, width: 390, height: 346 } } },
    "Right column",
    "Right heading",
  ],
  [
    "a lowered title",
    { ...content, boxes: { title: { x: 60, y: 446, width: 840, height: 48 } } },
    "Slide title",
    "Subtitle",
  ],
] as [string, SlideDoc, string, string][])(
  "keeps an empty hint above the title with %s and lets handles through",
  (_, slide, label, name) => {
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = slideStyles;
    const layer = (el: Element) => parseInt(getComputedStyle(el).zIndex);
    try {
      open(slide);
      const hint = screen.getByLabelText(name);
      const title = screen.getByLabelText("Slide title");
      function expectHintOnTop() {
        expect(layer(hint)).toBe(layer(title));
        expect(title.compareDocumentPosition(hint)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      }
      expectHintOnTop();
      expect(hint.style.getPropertyValue("--handle-holes")).toBe("");
      const move = screen.getByRole("button", { name: "Move " + label });
      act(() => move.focus());
      expectHintOnTop();
      expect(layer(move)).toBeLessThan(layer(title));
      expect(layer(move.parentElement!.querySelector(".slide-handle")!)).toBeGreaterThan(
        layer(title),
      );
      expect(hint.style.getPropertyValue("--handle-holes")).toContain("polygon");
      expect(getComputedStyle(hint.firstElementChild!).clipPath).toContain("polygon");
      expect(title.style.getPropertyValue("--handle-holes")).toBe("");
      act(() => move.blur());
      expect(hint.style.getPropertyValue("--handle-holes")).toBe("");
    } finally {
      sheet.remove();
    }
  },
);

it("cuts a hole for each visible handle and none for the side handles of a small box", () => {
  // At 960 pixels wide, one slide point is one pixel.
  function holes(width: number, height: number) {
    const edges = handleHoles({ x: 100, y: 200, width, height }, 60, 150)
      .slice(0, -1)
      .split("calc")
      .filter((part) => part.startsWith("(") && !part.includes("%"))
      .map((part) => {
        const css = part.slice(0, part.lastIndexOf(")") + 1);
        const js = css.replaceAll("cqw", " * 9.6").replaceAll("px", "");
        const clamp = (low: number, n: number, high: number) => Math.min(high, Math.max(low, n));
        return Math.round(
          (new Function("clamp", "return " + js) as (c: typeof clamp) => number)(clamp),
        );
      });
    return Array.from({ length: edges.length / 10 }, (_, i) => {
      const hole = edges.slice(i * 10, i * 10 + 10);
      const xs = hole.filter((_, n) => n % 2 === 0);
      const ys = hole.filter((_, n) => n % 2 === 1);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }).filter(([left, top, right, bottom]) => right! > left! && bottom! > top!);
  }
  const corners = (right: number, bottom: number) => [
    [16, 26, 40, 50],
    [right, 26, right + 24, 50],
    [16, bottom, 40, bottom + 24],
    [right, bottom, right + 24, bottom + 24],
  ];
  const all = holes(300, 100);
  expect(all).toHaveLength(8);
  expect(all).toEqual(
    expect.arrayContaining([
      ...corners(340, 150),
      [178, 26, 202, 50],
      [178, 150, 202, 174],
      [16, 88, 40, 112],
      [340, 88, 364, 112],
    ]),
  );
  expect(holes(20, 20)).toEqual(corners(60, 70));
  expect(holes(23, 23)).toEqual(corners(63, 73));
  expect(holes(24, 24)).toHaveLength(8);
});

it("notifies onSelectionChange as focus moves between text fields, visuals and deselection", () => {
  const seen: (string | undefined)[] = [];
  function Test() {
    const [slide, set] = useState<SlideDoc>({
      ...base,
      layout: "titleAndContent",
      body: "Watch the seeds",
      visual: {
        kind: "table",
        header: ["Metric", "Value"],
        rows: [["Latency", "12 ms"]],
      },
    });
    return (
      <Canvas
        slide={slide}
        theme="academic-clean"
        onSelectionChange={(role) => seen.push(role)}
        update={(change) => set((prev) => change(prev))}
      />
    );
  }
  render(<Test />);
  focus("Slide title");
  expect(seen.at(-1)).toBe("title");
  act(() => screen.getByLabelText("Header 1").focus());
  expect(seen.at(-1)).toBe("visual");
  fireEvent.keyDown(screen.getByLabelText("Header 1"), { key: "Escape" });
  expect(seen.at(-1)).toBeUndefined();
});

it("keeps an unfinished visual through cloned slides and drops it when the visual changes", () => {
  const maths = (latex: string): SlideDoc => ({
    ...base,
    layout: "titleAndContent",
    body: "",
    visual: { kind: "maths", block: { type: "blockMath", latex } },
  });
  const update = vi.fn();
  const canvas = (slide: SlideDoc) => (
    <Canvas slide={slide} theme="academic-clean" update={update} />
  );
  const { rerender } = render(canvas(maths("a + b")));
  fireEvent.click(screen.getByRole("button", { name: "Edit equation" }));
  fireEvent.change(screen.getByLabelText("LaTeX"), { target: { value: "\\hat{x}" } });
  expect(screen.getByRole("alert")).toHaveTextContent(/accents.*This edit isn’t saved/);

  // Saving and editing the notes both replace the slide with an equal copy.
  rerender(canvas({ ...structuredClone(maths("a + b")), speakerNotes: "Pause here" }));
  expect(screen.getByLabelText("LaTeX")).toHaveValue("\\hat{x}");
  expect(screen.getByRole("alert")).toHaveTextContent("accents");
  expect(update).not.toHaveBeenCalled();

  rerender(canvas(maths("c")));
  expect(screen.getByLabelText("LaTeX")).toHaveValue("c");
  expect(screen.queryByRole("alert")).toBeNull();

  // Returning to the first value does not bring the discarded text back.
  rerender(canvas(maths("a + b")));
  expect(screen.getByLabelText("LaTeX")).toHaveValue("a + b");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("reports an invalid visual edit until it is fixed, reverted or left behind", () => {
  const seen: boolean[] = [];
  const slide: SlideDoc = {
    ...base,
    layout: "titleAndContent",
    body: "",
    visual: {
      kind: "diagram",
      structure: "process",
      labels: ["Plan", "Build"],
      links: [{ from: 0, to: 1 }],
    },
  };
  const { unmount } = render(
    <Canvas
      slide={slide}
      theme="academic-clean"
      update={() => {}}
      onInvalidVisualDraft={(open) => seen.push(open)}
    />,
  );
  const clear = () => fireEvent.change(screen.getByLabelText("Label 1"), { target: { value: "" } });
  act(() => screen.getByLabelText("Label 1").focus());
  expect(seen).toEqual([]);
  clear();
  expect(seen).toEqual([true]);
  fireEvent.click(screen.getByRole("button", { name: "Revert" }));
  expect(seen).toEqual([true, false]);
  clear();
  fireEvent.change(screen.getByLabelText("Label 1"), { target: { value: "Design" } });
  expect(seen).toEqual([true, false, true, false]);
  clear();
  unmount();
  expect(seen.slice(4)).toEqual([true, false]);
});

it("keeps visual editing on a toolbar scrollbar press and closes it on an outside press", () => {
  open({
    ...content,
    visual: { kind: "table", header: ["Route", "Distance"], rows: [["North", "12 km"]] },
  });
  const cell = focus("Header 1");
  const remove = screen.getByRole("button", { name: "Remove visual" });
  const scroller = remove.closest<HTMLElement>(".overflow-x-auto")!;
  fireEvent.pointerDown(scroller);
  expect(cell).toHaveFocus();
  act(() => scroller.focus());
  expect(scroller).toHaveFocus();
  expect(remove).toBeInTheDocument();
  fireEvent.pointerDown(screen.getByRole("textbox", { name: "Slide body" }));
  expect(remove).not.toBeInTheDocument();
});

it("announces an invalid visual edit and keeps Revert outside the scrolling controls", () => {
  open({
    ...content,
    visual: { kind: "table", header: ["Route", "Distance"], rows: [["North", "12 km"]] },
  });
  fireEvent.change(focus("Header 1"), { target: { value: "" } });
  fireEvent.change(focus("Header 2"), { target: { value: "" } });
  const alert = screen.getByRole("alert");
  const revert = screen.getByRole("button", { name: "Revert" });
  const scroller = screen
    .getByRole("button", { name: "Remove visual" })
    .closest(".overflow-x-auto")!;
  expect(alert).toHaveTextContent("This edit isn’t saved.");
  expect(scroller).not.toContainElement(alert);
  expect(scroller).not.toContainElement(revert);
  fireEvent.click(revert);
  expect(alert).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Header 1" })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Header 2" })).toHaveValue("Distance");
});
