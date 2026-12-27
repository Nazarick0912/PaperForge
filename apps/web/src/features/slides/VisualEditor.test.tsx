import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { documentResponse } from "../../tests/document-response";
import {
  SlideDeckSchema,
  SourceRetrievalSchema,
  projectSourceSegmentText,
  slidePresentation,
  type SlideDeck,
  type SlideVisual,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { setWorkspaceUser, type SlideDoc } from "../../lib/workspace";
import { UploadProvider } from "../../components/studio/Upload";
import { Canvas } from "./Canvas";
import slideStyles from "./slideText.css?raw";
import { SlidesEditor } from "./index";

const uuid = () => crypto.randomUUID();

function stubNarrowScreen() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("639px"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function renderCanvas(initial: SlideDoc) {
  let current = initial;
  function Harness() {
    const [slide, setSlide] = useState(initial);
    return (
      <Canvas
        slide={slide}
        theme="academic-clean"
        update={(change) => {
          current = change(current);
          setSlide(current);
        }}
      />
    );
  }
  render(<Harness />);
  return {
    slide: () => current,
    visual: () => (current.layout === "titleAndContent" ? current.visual : undefined),
  };
}

const baseSlide = (visual?: SlideVisual): SlideDoc => ({
  id: uuid(),
  title: "Sorting networks",
  layout: "titleAndContent",
  body: "Compare adjacent wires.",
  sourceReferences: [],
  ...(visual ? { visual } : {}),
});

afterEach(() => {
  vi.unstubAllGlobals();
  setWorkspaceUser(null);
});

it.each([
  ["Header 1", { kind: "table", header: ["Name", "Time"], rows: [["A", "1"]] }],
  [
    "Label 1",
    { kind: "diagram", structure: "process", labels: ["A", "B"], links: [{ from: 0, to: 1 }] },
  ],
] satisfies [string, SlideVisual][])("leaves Enter to the IME in %s", (label, visual) => {
  renderCanvas(baseSlide(visual));
  const input = screen.getByLabelText(label);
  act(() => input.focus());
  expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(true);
  expect(input).toHaveFocus();
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  expect(input).not.toHaveFocus();
});

it("edits table cells directly on the slide, moves and removes rows/columns, and guards empty headers", () => {
  const read = renderCanvas(
    baseSlide({
      kind: "table",
      header: ["Algorithm", "Time"],
      rows: [
        ["Merge", "O(n log n)"],
        ["Bubble", "O(n^2)"],
      ],
    }),
  );

  // Clicking/focusing a cell directly on the slide edits in place with no modal dialog.
  const h1 = screen.getByLabelText("Header 1");
  expect(h1.closest("article")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => h1.focus());
  fireEvent.change(h1, { target: { value: "Method" } });
  expect(read.visual()).toMatchObject({
    kind: "table",
    header: ["Method", "Time"],
  });

  // Clearing all headers keeps local draft and displays an inline alert without saving invalid state.
  fireEvent.change(h1, { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Header 2"), { target: { value: "" } });
  expect(screen.getByRole("alert")).toHaveTextContent(/at least one column header/i);
  expect(read.visual()).toMatchObject({
    header: ["", "Time"],
  });
  fireEvent.click(screen.getByRole("button", { name: "Revert" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText("Header 2")).toHaveValue("Time");
  fireEvent.change(screen.getByLabelText("Header 1"), { target: { value: "Method" } });

  // Add column from edge button & move columns left/right.
  fireEvent.click(screen.getByRole("button", { name: "Insert column at right edge" }));
  expect(screen.getByLabelText("Header 3")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Header 3"), { target: { value: "Space" } });
  fireEvent.click(screen.getByRole("button", { name: "Move column 3 left" }));
  expect(read.visual()).toMatchObject({
    header: ["Method", "Space", "Time"],
  });

  // Move rows up/down and remove a row.
  const row2 = screen.getByLabelText("Row 2, column 1");
  act(() => row2.focus());
  fireEvent.click(screen.getByRole("button", { name: "Move row 2 up" }));
  expect(read.visual()).toMatchObject({
    rows: [
      ["Bubble", "", "O(n^2)"],
      ["Merge", "", "O(n log n)"],
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Insert row at bottom edge" }));
  expect(screen.getByLabelText("Row 3, column 1")).toBeInTheDocument();
  act(() => screen.getByLabelText("Row 3, column 1").focus());
  fireEvent.click(screen.getByRole("button", { name: "Remove row 3" }));
  expect(screen.queryByLabelText("Row 3, column 1")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("edits diagram labels directly on the slide, reorders steps, switches structure and sets hierarchy parent", () => {
  const read = renderCanvas(
    baseSlide({
      kind: "diagram",
      structure: "process",
      labels: ["Split", "Sort", "Merge"],
      links: [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    }),
  );

  const label2 = screen.getByLabelText("Label 2");
  expect(label2.closest("article")).toBeTruthy();
  act(() => label2.focus());
  fireEvent.change(label2, { target: { value: "Recurse" } });
  expect(read.visual()).toMatchObject({
    labels: ["Split", "Recurse", "Merge"],
  });

  // Blank label shows inline alert without losing typing or saving invalid schema.
  fireEvent.change(label2, { target: { value: "" } });
  expect(screen.getByRole("alert")).toHaveTextContent(/diagram label/i);
  expect(label2).toHaveValue("");
  fireEvent.change(label2, { target: { value: "Recurse" } });
  expect(screen.queryByRole("alert")).toBeNull();

  // Add step beside selected node and switch structure to cycle then hierarchy.
  fireEvent.click(screen.getByRole("button", { name: "Insert step beside label 2" }));
  expect(screen.getByLabelText("Label 4")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Structure"), { target: { value: "cycle" } });
  expect(read.visual()).toMatchObject({
    structure: "cycle",
  });
  fireEvent.change(screen.getByLabelText("Structure"), { target: { value: "hierarchy" } });
  act(() => screen.getByLabelText("Label 3").focus());
  fireEvent.change(screen.getByLabelText("Parent of label 3"), { target: { value: "1" } });
  expect(read.visual()).toMatchObject({
    structure: "hierarchy",
    links: expect.arrayContaining([{ from: 1, to: 2 }]),
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("adds, moves and removes hierarchy labels from the toolbar and keeps their parents", () => {
  const read = renderCanvas(
    baseSlide({
      kind: "diagram",
      structure: "hierarchy",
      labels: ["Root", "Left", "Right"],
      links: [
        { from: 0, to: 1 },
        { from: 0, to: 2 },
      ],
    }),
  );
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  act(() => screen.getByLabelText("Label 2").focus());
  click("Add label");
  expect(read.visual()).toMatchObject({
    labels: ["Root", "Left", "Right", "Step 4"],
    links: [
      { from: 0, to: 1 },
      { from: 0, to: 2 },
      { from: 1, to: 3 },
    ],
  });
  expect(screen.getByLabelText("Label 4")).toHaveFocus();

  act(() => screen.getByLabelText("Label 2").focus());
  click("Move label 2 down");
  expect(read.visual()).toMatchObject({
    labels: ["Root", "Right", "Left", "Step 4"],
    links: [
      { from: 0, to: 1 },
      { from: 0, to: 2 },
      { from: 2, to: 3 },
    ],
  });
  // The toolbar follows the moved label. A click selects the one that still has focus.
  expect(screen.getByRole("button", { name: "Remove label 3" })).toBeVisible();
  fireEvent.click(screen.getByLabelText("Label 2"));
  expect(screen.getByRole("button", { name: "Remove label 2" })).toBeVisible();

  act(() => screen.getByLabelText("Label 3").focus());
  click("Remove label 3");
  expect(read.visual()).toMatchObject({
    labels: ["Root", "Right", "Step 4"],
    links: [
      { from: 0, to: 1 },
      { from: 0, to: 2 },
    ],
  });
});

it("edits code in place and shows an overflow alert without silently clipping", () => {
  const read = renderCanvas(
    baseSlide({
      kind: "code",
      block: { type: "codeBlock", text: "const x = 1;" },
    }),
  );

  // Initially renders exact code preview; clicking activates in-place monospace textarea.
  fireEvent.click(screen.getByRole("button", { name: "Edit code" }));
  const input = screen.getByLabelText("Code");
  expect(input.closest("article")).toBeTruthy();
  expect(input).toHaveAttribute("spellcheck", "false");
  fireEvent.change(input, { target: { value: "const x = 2;\nreturn x;" } });
  expect(read.visual()).toMatchObject({
    kind: "code",
    block: { type: "codeBlock", text: "const x = 2;\nreturn x;" },
  });

  // Overflowing code keeps draft visible and reports error without saving clipped code.
  const tooLong = Array.from({ length: 45 }, (_, i) => `const line${i} = ${i};`).join("\n");
  fireEvent.change(input, { target: { value: tooLong } });
  expect(screen.getByRole("alert")).toHaveTextContent(/Shorten the code/i);
  expect(input).toHaveValue(tooLong);
  expect(read.visual()).toMatchObject({
    block: { text: "const x = 2;\nreturn x;" },
  });

  // Escape exits editing cleanly after fixing.
  fireEvent.change(input, { target: { value: "return 42;" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByLabelText("Code")).toBeNull();
  expect(screen.getByRole("button", { name: "Edit code" })).toBeInTheDocument();
});

it("shows editable LaTeX alongside live preview while maths is selected and returns to rendered KaTeX on Escape", () => {
  const read = renderCanvas(
    baseSlide({
      kind: "maths",
      block: { type: "blockMath", latex: "a^2 + b^2 = c^2" },
    }),
  );

  expect(screen.queryByLabelText("LaTeX")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit equation" }));
  const latex = screen.getByLabelText("LaTeX");
  expect(latex.closest("article")).toBeTruthy();
  expect(latex).toHaveValue("a^2 + b^2 = c^2");
  expect(document.querySelector(".katex")).toBeTruthy();

  // Invalid/unsupported formula alerts without corrupting saved slide.
  fireEvent.change(latex, { target: { value: "\\hat{x}" } });
  expect(screen.getByRole("alert")).toHaveTextContent("accents");
  expect(read.visual()).toMatchObject({
    block: { latex: "a^2 + b^2 = c^2" },
  });

  // Valid update commits and Escape returns to pure rendered KaTeX view.
  fireEvent.change(latex, { target: { value: "\\frac{a}{b}" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(read.visual()).toMatchObject({
    block: { latex: "\\frac{a}{b}" },
  });
  fireEvent.keyDown(latex, { key: "Escape" });
  expect(screen.queryByLabelText("LaTeX")).toBeNull();
  expect(screen.getByRole("button", { name: "Edit equation" })).toBeInTheDocument();
});

it("coexists with BoxFrame keyboard move/resize and Enter-to-edit", () => {
  const read = renderCanvas(
    baseSlide({
      kind: "table",
      header: ["Key", "Val"],
      rows: [["A", "1"]],
    }),
  );

  const moveVisual = screen.getByRole("button", { name: "Move Visual" });
  act(() => moveVisual.focus());
  fireEvent.keyDown(moveVisual, { key: "ArrowRight" });
  expect(read.slide().boxes?.visual).toBeDefined();
  fireEvent.keyDown(moveVisual, { key: "Enter" });
  expect(screen.getByLabelText("Header 1")).toHaveFocus();
});

it("provides a docked mobile inline edit sheet on narrow viewports (390x844)", () => {
  stubNarrowScreen();

  const read = renderCanvas(
    baseSlide({
      kind: "table",
      header: ["Stage", "Duration"],
      rows: [["Setup", "5 min"]],
    }),
  );

  // On phone viewports, tapping the visual opens the docked sheet directly below the slide.
  expect(screen.queryByRole("region", { name: "Edit table" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit table" }));
  const sheet = screen.getByRole("region", { name: "Edit table" });
  expect(sheet).toBeVisible();
  expect(sheet.closest("article")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();

  const header1 = screen.getByLabelText("Header 1");
  expect(sheet).toContainElement(header1);
  fireEvent.change(header1, { target: { value: "Phase" } });
  expect(read.visual()).toMatchObject({
    header: ["Phase", "Duration"],
  });

  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("region", { name: "Edit table" })).toBeNull();
});

it.each([
  [
    "diagram",
    "Edit diagram",
    {
      kind: "diagram",
      structure: "process",
      labels: ["Input", "Output"],
      links: [{ from: 0, to: 1 }],
    } as SlideVisual,
    "Label 1",
    "Parse",
  ],
  [
    "code",
    "Edit code",
    { kind: "code", block: { type: "codeBlock", text: "let a = 1;" } } as SlideVisual,
    "Code",
    "let a = 2;",
  ],
  [
    "maths",
    "Edit equation",
    { kind: "maths", block: { type: "blockMath", latex: "x + 1" } } as SlideVisual,
    "LaTeX",
    "x + 2",
  ],
] as const)(
  "edits %s comfortably in the docked mobile sheet on narrow viewports",
  (_kind, regionName, visual, fieldLabel, nextValue) => {
    stubNarrowScreen();
    const read = renderCanvas(baseSlide(visual));
    fireEvent.click(screen.getByRole("button", { name: regionName }));
    const sheet = screen.getByRole("region", { name: regionName });
    expect(sheet).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    const field = screen.getByLabelText(fieldLabel);
    expect(sheet).toContainElement(field);
    fireEvent.change(field, { target: { value: nextValue } });
    expect(JSON.stringify(read.visual())).toContain(nextValue);
  },
);

it.each([
  [
    "table",
    ["Header 1", "Row 1, column 1"],
    {
      kind: "table",
      header: ["Average running time on nearly sorted input", "Space"],
      rows: [["Anunbrokenidentifierthatstillhastowrapinsidethecell", "O(1)"]],
    },
  ],
  [
    "diagram",
    ["Label 1"],
    {
      kind: "diagram",
      structure: "process",
      labels: ["Split the list into halves repeatedly", "Merge"],
      links: [{ from: 0, to: 1 }],
    },
  ],
] as [string, string[], SlideVisual][])(
  "sizes %s fields by their wrapped text so no line is clipped",
  (_kind, names, visual) => {
    renderCanvas(baseSlide(visual));
    for (const name of names) {
      const field = screen.getByLabelText<HTMLTextAreaElement>(name);
      const mirror = field.previousElementSibling!;
      // Both share one grid cell. The mirror sets its height and the field fills it.
      expect(field.parentElement).toHaveClass("grid");
      expect(mirror).toHaveTextContent(field.value);
      expect(mirror).toHaveClass("col-start-1", "row-start-1", "whitespace-pre-wrap");
      expect(field).toHaveClass("col-start-1", "row-start-1", "h-full", "w-full");
      // Different breaking rules would give the two a different number of lines.
      expect(mirror).toHaveClass("wrap-anywhere");
      expect(field).toHaveClass("wrap-anywhere");
    }
  },
);

it("wraps a valid long code line while it is edited", () => {
  const line = `const total = ${"value + ".repeat(10)}1;`.padEnd(97, "/");
  renderCanvas(baseSlide({ kind: "code", block: { type: "codeBlock", text: line } }));
  fireEvent.click(screen.getByRole("button", { name: "Edit code" }));
  const input = screen.getByLabelText("Code");
  expect(input).toHaveValue(line);
  expect(input).toHaveClass("whitespace-pre-wrap", "break-all");
  expect(input).not.toHaveClass("whitespace-pre");
  expect(input.style.overflow).toBe("auto");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps Tab moving from the last cell through the toolbar and on to the slide text", () => {
  renderCanvas(
    baseSlide({
      kind: "table",
      header: ["A", "B", "C", "D", "E"],
      rows: Array.from({ length: 8 }, () => ["1", "2", "3", "4", "5"]),
    }),
  );
  const cell = screen.getByLabelText("Row 8, column 5");
  act(() => cell.focus());
  // A full table has no insert buttons, so this cell is the last control on the visual.
  expect(fireEvent.keyDown(cell, { key: "Tab" })).toBe(false);
  const first = screen.getByRole("button", { name: "Move row 8 up" });
  expect(first).toHaveFocus();
  expect(screen.getByRole("button", { name: "Remove column 5" })).toBeEnabled();

  fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
  expect(cell).toHaveFocus();

  const last = screen.getByRole("button", { name: "Remove visual" });
  act(() => last.focus());
  expect(last).toBeInTheDocument();
  fireEvent.keyDown(last, { key: "Tab" });
  expect(screen.getByLabelText("Slide title")).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Remove visual" })).toBeNull();
});

it("tabs from the insert buttons to the toolbar", () => {
  renderCanvas(baseSlide({ kind: "table", header: ["A", "B"], rows: [["1", "2"]] }));
  const cell = screen.getByLabelText("Row 1, column 2");
  act(() => cell.focus());
  expect(fireEvent.keyDown(cell, { key: "Tab" })).toBe(true);
  const insert = screen.getByRole("button", { name: "Insert row at bottom edge" });
  act(() => insert.focus());
  fireEvent.keyDown(insert, { key: "Tab" });
  expect(screen.getByRole("button", { name: "Add row" })).toHaveFocus();
});

it.each<[string, string, string, string, SlideVisual]>([
  [
    "table cell",
    "Row 1, column 2",
    "Insert row at bottom edge",
    "Add row",
    { kind: "table", header: ["A", "B"], rows: [["1", "2"]] },
  ],
  [
    "diagram label",
    "Label 2",
    "Insert step beside label 2",
    "Remove visual",
    {
      kind: "diagram",
      structure: "process",
      labels: ["Plan", "Build"],
      links: [{ from: 0, to: 1 }],
    },
  ],
])(
  "tabs from the last %s to the toolbar when a small slide hides the insert buttons",
  (_, field, insert, toolbarButton, visual) => {
    const style = document.createElement("style");
    style.textContent = ".slide-visual-edge { display: none; }";
    document.head.append(style);
    try {
      renderCanvas(baseSlide(visual));
      const control = screen.getByLabelText(field);
      act(() => control.focus());
      expect(screen.getByLabelText(insert)).not.toBeVisible();
      expect(fireEvent.keyDown(control, { key: "Tab" })).toBe(false);
      expect(document.activeElement?.closest("[data-visual-toolbar]")).not.toBeNull();
      expect(screen.getByRole("button", { name: toolbarButton })).toBeInTheDocument();
    } finally {
      style.remove();
    }
  },
);

it.each([
  ["Edit table", "Header 1", { kind: "table", header: ["A", "B"], rows: [["1", "2"]] }],
  [
    "Edit diagram",
    "Structure",
    { kind: "diagram", structure: "process", labels: ["A", "B"], links: [{ from: 0, to: 1 }] },
  ],
] as [string, string, SlideVisual][])(
  "moves keyboard focus into the phone sheet from %s and keeps it open",
  (name, field, visual) => {
    stubNarrowScreen();
    renderCanvas(baseSlide(visual));
    const tap = screen.getByRole("button", { name });
    act(() => tap.focus());
    // Enter reaches the button as a click with no click count.
    fireEvent.click(tap, { detail: 0 });
    const sheet = screen.getByRole("region", { name });
    expect(screen.getByLabelText(field)).toHaveFocus();
    for (const control of sheet.querySelectorAll<HTMLElement>(
      "input:enabled, select:enabled, button:enabled",
    )) {
      act(() => control.focus());
      expect(sheet).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(tap).toHaveFocus();

    // A tap leaves focus alone, but Tab still leads into the open sheet.
    fireEvent.click(tap, { detail: 1 });
    expect(tap).toHaveFocus();
    fireEvent.keyDown(tap, { key: "Tab" });
    expect(screen.getByLabelText(field)).toHaveFocus();
  },
);

/** Measures an insert button in slide points, on a slide drawn at one pixel per point. */
function insertRect(button: HTMLElement) {
  const size = Number(/\.slide-visual-edge \{[^}]*?width: (\d+)px/.exec(slideStyles)![1]);
  const [, x, y] = /translate(?:Y)?\((?:(-?\d+)%, )?(-?\d+)%\)/.exec(button.style.transform) ?? [];
  const left = parseFloat(button.style.left) * 9.6 + (Number(x ?? 0) / 100) * size;
  const top = parseFloat(button.style.top) * 9.6 + (Number(y ?? 0) / 100) * size;
  return { left, top, right: left + size, bottom: top + size };
}

it.each([
  [
    "table",
    ["Header 1"],
    { kind: "table", header: ["A", "B"], rows: [["1", "2"]] },
    { x: 300, y: 200, width: 120, height: 60 },
  ],
  [
    "diagram",
    ["Label 1", "Label 2", "Label 3"],
    {
      kind: "diagram",
      structure: "process",
      labels: ["A", "B", "C"],
      links: [
        { from: 0, to: 1 },
        { from: 1, to: 2 },
      ],
    },
    { x: 60, y: 170, width: 840, height: 300 },
  ],
] as [string, string[], SlideVisual, { x: number; y: number; width: number; height: number }][])(
  "keeps %s insert buttons off every resize handle",
  (_kind, fields, visual, box) => {
    renderCanvas({ ...baseSlide(visual), boxes: { visual: box } });
    for (const field of fields) {
      act(() => screen.getByLabelText(field).focus());
      const buttons = screen.getAllByRole("button", { name: /^Insert / });
      expect(buttons).toHaveLength(visual.kind === "table" ? 2 : 1);
      for (const button of buttons) {
        const edge = insertRect(button);
        for (const row of [0, 0.5, 1])
          for (const column of [0, 0.5, 1]) {
            if (row === 0.5 && column === 0.5) continue;
            // Handles are 24px squares centred 12px outside the frame.
            const x = box.x + column * box.width + column * 24 - 12;
            const y = box.y + row * box.height + row * 24 - 12;
            const apart =
              edge.right <= x - 12 ||
              edge.left >= x + 12 ||
              edge.bottom <= y - 12 ||
              edge.top >= y + 12;
            expect(apart, `${button.ariaLabel} over handle ${column},${row}`).toBe(true);
          }
      }
    }
  },
);

it("lists and moves phone diagram labels in reading order", () => {
  stubNarrowScreen();
  const read = renderCanvas(
    baseSlide({
      kind: "diagram",
      structure: "process",
      labels: ["Second", "First", "Third"],
      links: [
        { from: 1, to: 0 },
        { from: 0, to: 2 },
      ],
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit diagram" }));
  const values = () => screen.getAllByLabelText<HTMLInputElement>(/^Label \d$/).map((e) => e.value);
  expect(values()).toEqual(["First", "Second", "Third"]);

  fireEvent.click(screen.getByRole("button", { name: "Move label 1 down" }));
  expect(values()).toEqual(["Second", "First", "Third"]);
  expect(read.visual()).toMatchObject({
    labels: ["Second", "First", "Third"],
    links: [
      { from: 0, to: 1 },
      { from: 1, to: 2 },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "Remove label 2" }));
  expect(values()).toEqual(["Second", "Third"]);
});

it("numbers diagram labels on the slide in reading order", () => {
  const read = renderCanvas(
    baseSlide({
      kind: "diagram",
      structure: "process",
      labels: ["Second", "First", "Third"],
      links: [
        { from: 1, to: 0 },
        { from: 0, to: 2 },
      ],
    }),
  );
  expect(screen.getByLabelText("Label 1")).toHaveValue("First");
  fireEvent.change(screen.getByLabelText("Label 1"), { target: { value: "Start" } });
  expect(read.visual()).toMatchObject({ labels: ["Start", "Second", "Third"] });
});

describe("figure picking, replacement, alt-text editing and citation sync", () => {
  const docA = uuid();
  const docB = uuid();
  const segA = uuid();
  const segB = uuid();
  const assetA = uuid();
  const assetB = uuid();
  const deckId = uuid();
  const slideId = uuid();
  let saved: SlideDeck[];
  let deck: SlideDeck;
  let sourceA: SourceDocument, sourceB: SourceDocument;

  beforeEach(() => {
    setWorkspaceUser(uuid());
    saved = [];
    deck = SlideDeckSchema.parse({
      id: deckId,
      title: "Optics",
      theme: "academic-clean",
      aspectRatio: "16:9",
      sourceReferences: [
        { documentId: docA, segmentId: segA },
        { documentId: docB, segmentId: segB },
      ],
      sections: [
        {
          id: uuid(),
          title: "Lenses",
          sourceReferences: [
            { documentId: docA, segmentId: segA },
            { documentId: docB, segmentId: segB },
          ],
          slides: [
            {
              id: slideId,
              title: "Refraction",
              layout: "titleAndContent",
              body: {
                blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Light bends." }] }],
              },
              sourceReferences: [{ documentId: docA, segmentId: segA }],
            },
            {
              id: uuid(),
              title: "Mirrors",
              layout: "titleAndContent",
              body: {
                blocks: [
                  { type: "paragraph", inlines: [{ type: "text", text: "Light reflects." }] },
                ],
              },
              sourceReferences: [{ documentId: docB, segmentId: segB }],
            },
          ],
        },
      ],
    });
    const makeSource = (
      id: string,
      fileName: string,
      segId: string,
      assetId: string,
      label: string,
      sha: string,
    ) => {
      const evidence: SourceSegmentEvidence = {
        segmentId: segId,
        kind: "figure",
        origin: "ai",
        aiProvenance: {
          provider: "gemini",
          model: "gemini-2.5-flash",
          promptVersion: "v2",
          responseSchemaVersion: "v1",
        },
        provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        visualAssetIds: [assetId],
        figure: {
          caption: label,
          visibleLabels: [label],
          components: [{ id: "comp-1", label, kind: "diagram" }],
          relationships: [],
        },
      };
      return SourceRetrievalSchema.parse({
        source: {
          id,
          fileName,
          format: "pdf",
          status: "ready",
          segments: [
            {
              id: segId,
              text: projectSourceSegmentText(evidence),
              locator: { kind: "pdf-page", pageNumber: 1 },
            },
          ],
          warnings: [],
          ingestion: {
            version: 1,
            segmentEvidence: [evidence],
            visualAssets: [
              {
                id: assetId,
                kind: "rendered-page",
                mimeType: "image/png",
                byteLength: 3,
                sha256: sha,
                widthPx: 400,
                heightPx: 300,
                provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
              },
            ],
            auxiliaryContent: [],
            unresolvedVisuals: [],
          },
        },
      }).source;
    };
    sourceA = makeSource(
      docA,
      "OpticsA.pdf",
      segA,
      assetA,
      "Convex lens ray diagram",
      "a".repeat(64),
    );
    sourceB = makeSource(
      docB,
      "OpticsB.pdf",
      segB,
      assetB,
      "Concave mirror ray diagram",
      "b".repeat(64),
    );
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:mock-figure"),
        revokeObjectURL: vi.fn(),
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        const path = String(url).replace("/api/v1/", "");
        if (init?.method === "PUT") {
          const parsed = SlideDeckSchema.parse(JSON.parse(String(init.body)));
          saved.push(parsed);
          return documentResponse(parsed);
        }
        if (path === "courses") return Response.json({ courses: [] });
        if (path === "assessments") return Response.json([]);
        if (path === "slides/generation/options") return Response.json(false);
        if (path === "slides")
          return Response.json({
            decks: [
              {
                id: deckId,
                title: "Optics",
                status: "draft",
                themeId: "academic-clean",
                courseCode: null,
                slideCount: 1,
                createdAt: null,
                updatedAt: null,
              },
            ],
          });
        if (path === "slides/" + deckId) return documentResponse(deck);
        if (path === "sources")
          return Response.json({
            sources: [
              {
                id: docA,
                fileName: "OpticsA.pdf",
                format: "pdf",
                status: "ready",
                segmentCount: 1,
                warningCount: 0,
                retainedVisualCount: 1,
                unresolvedVisualCount: 0,
              },
              {
                id: docB,
                fileName: "OpticsB.pdf",
                format: "pdf",
                status: "ready",
                segmentCount: 1,
                warningCount: 0,
                retainedVisualCount: 1,
                unresolvedVisualCount: 0,
              },
            ],
          });
        if (path === "sources/" + docA) return Response.json({ source: sourceA });
        if (path === "sources/" + docB) return Response.json({ source: sourceB });
        if (path.includes("/assets/"))
          return new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "Content-Type": "image/png" },
          });
        throw new Error("Unexpected fetch: " + path);
      }),
    );
  });

  it("inserts a figure via compact non-modal popover, edits alt text, replaces figure and syncs citations", async () => {
    render(
      <MemoryRouter initialEntries={["/slides/" + deckId]}>
        <UploadProvider>
          <Routes>
            <Route path="/slides/:id" element={<SlidesEditor />} />
          </Routes>
        </UploadProvider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Figure" }));

    // Opens compact non-modal region panel (never a modal dialog).
    expect(screen.queryByRole("dialog")).toBeNull();
    const picker = await screen.findByRole("region", { name: "Choose a figure" });
    expect(picker).toBeVisible();
    const choiceA = await screen.findByRole("button", { name: /OpticsA\.pdf/ });
    fireEvent.click(choiceA);

    // Figure is now on the slide and Figure options popover opens beside it.
    expect(screen.queryByRole("dialog")).toBeNull();
    const options = await screen.findByRole("region", { name: "Figure options" });
    expect(options).toBeVisible();

    // Replace with Figure B from another source and verify citation sync.
    const choiceB = await screen.findByRole("button", { name: /OpticsB\.pdf/ });
    fireEvent.click(choiceB);
    fireEvent.change(screen.getByLabelText("Alt text"), {
      target: { value: "Concave mirror updated" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.sections[0]!.slides[0]).toMatchObject({
      visual: {
        kind: "figure",
        assetId: assetB,
        altText: "Concave mirror updated",
      },
      sourceReferences: [
        { documentId: docA, segmentId: segA },
        { documentId: docB, segmentId: segB },
      ],
    });

    // Remove visual via toolbar releases the figure-only citation and Undo restores it.
    fireEvent.click(screen.getByRole("button", { name: "Remove visual" }));
    expect(screen.getByRole("button", { name: "Add visual" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]!.sections[0]!.slides[0]!.sourceReferences).toEqual([
      { documentId: docA, segmentId: segA },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("button", { name: "Visual" })).toBeEnabled();

    // A layout without room for the figure releases the citation too.
    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Section" }));
    fireEvent.click(screen.getByRole("button", { name: "Change layout" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved).toHaveLength(3));
    expect(saved[2]!.sections[0]!.slides[0]).toMatchObject({
      layout: "sectionDivider",
      sourceReferences: [{ documentId: docA, segmentId: segA }],
    });
  });

  it.each(["the Visual menu", "Replace figure"])(
    "widens a moved box for the citation of a figure chosen from %s",
    async (from) => {
      sourceB = { ...sourceB, fileName: `Notes on ${"concave mirrors and ".repeat(5)}light.pdf` };
      const [section] = deck.sections;
      const [slide, ...others] = section!.slides;
      const figure = {
        kind: "figure",
        assetId: assetA,
        citation: { documentId: docA, segmentId: segA },
        altText: "Lens",
      };
      deck = SlideDeckSchema.parse({
        ...deck,
        sections: [
          {
            ...section,
            slides: [
              {
                ...slide,
                visual:
                  from === "Replace figure"
                    ? figure
                    : { kind: "table", header: ["A", "B"], rows: [["1", "2"]] },
                boxes: { visual: { x: 300, y: 150, width: 165, height: 240 } },
              },
              ...others,
            ],
          },
        ],
      });
      render(
        <MemoryRouter initialEntries={["/slides/" + deckId]}>
          <UploadProvider>
            <Routes>
              <Route path="/slides/:id" element={<SlidesEditor />} />
            </Routes>
          </UploadProvider>
        </MemoryRouter>,
      );
      if (from === "Replace figure") {
        fireEvent.click(await screen.findByRole("button", { name: "Edit figure: Lens" }));
      } else {
        fireEvent.click(await screen.findByRole("button", { name: "Visual" }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Figure" }));
      }
      fireEvent.click(await screen.findByRole("button", { name: /Notes on concave/ }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saved).toHaveLength(1));

      const next = saved[0]!.sections[0]!.slides[0]!;
      expect(next).toMatchObject({ visual: { kind: "figure", assetId: assetB } });
      // The export check wraps the same credit and allows it two lines.
      const lines = (width: number) =>
        slidePresentation.citationLines(
          next.sourceReferences,
          [sourceA, sourceB],
          width,
          slidePresentation.themes[deck.theme].body.label,
        )!.length;
      expect(next.sourceReferences).toHaveLength(2);
      expect(lines(165)).toBeGreaterThan(2);
      expect(next.boxes?.visual).toMatchObject({ x: 300, y: 150 });
      expect(lines(next.boxes!.visual!.width)).toBeLessThanOrEqual(2);
    },
  );

  it("tabs from the figure options to the toolbar and returns to the figure on Escape", async () => {
    render(
      <MemoryRouter initialEntries={["/slides/" + deckId]}>
        <UploadProvider>
          <Routes>
            <Route path="/slides/:id" element={<SlidesEditor />} />
          </Routes>
        </UploadProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Figure" }));
    fireEvent.click(await screen.findByRole("button", { name: /OpticsA\.pdf/ }));
    const options = await screen.findByRole("region", { name: "Figure options" });
    const last = await screen.findByRole("button", { name: /OpticsB\.pdf/ });
    act(() => last.focus());
    fireEvent.keyDown(last, { key: "Tab" });
    const replace = screen.getByRole("button", { name: "Replace figure" });
    expect(replace).toHaveFocus();
    act(() => last.focus());
    fireEvent.keyDown(options, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Figure options" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Edit figure/ })).toHaveFocus();
  });

  it("does not switch slides when pressing Arrow keys inside visual inputs or controls", async () => {
    render(
      <MemoryRouter initialEntries={["/slides/" + deckId]}>
        <UploadProvider>
          <Routes>
            <Route path="/slides/:id" element={<SlidesEditor />} />
          </Routes>
        </UploadProvider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Table" }));
    expect(screen.getByText("1 / 2")).toBeVisible();

    const header1 = screen.getByLabelText("Header 1");
    fireEvent.keyDown(header1, { key: "ArrowRight" });
    expect(screen.getByText("1 / 2")).toBeVisible();

    const addRow = screen.getByRole("button", { name: "Add row" });
    fireEvent.keyDown(addRow, { key: "ArrowRight" });
    expect(screen.getByText("1 / 2")).toBeVisible();
  });
});

it("selects a diagram label from anywhere in its box", () => {
  renderCanvas(
    baseSlide({
      kind: "diagram",
      structure: "process",
      labels: ["Split", "Merge"],
      links: [{ from: 0, to: 1 }],
    }),
  );
  const field = screen.getByLabelText("Label 2");
  const padding = field.parentElement!.parentElement!;
  fireEvent.pointerDown(padding);
  fireEvent.click(padding);
  expect(field).toHaveFocus();
  expect(screen.getByLabelText("Structure")).toBeVisible();
  expect(document.querySelector('.slide-frame[data-role="visual"][data-selected]')).toBeTruthy();
});
