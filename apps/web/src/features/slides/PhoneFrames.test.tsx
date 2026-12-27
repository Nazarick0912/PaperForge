import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { documentResponse } from "../../tests/document-response";
import {
  SlideDeckSchema,
  chartLayout,
  slidePresentation,
  type SlideDeck,
  type SlideVisual,
} from "@paperforge/shared";
import { UploadProvider } from "../../components/studio/Upload";
import { setWorkspaceUser, type SlideDoc } from "../../lib/workspace";
import { Canvas } from "./Canvas";
import { SlidesEditor } from "./index";
import slideStyles from "./slideText.css?raw";

const uuid = () => crypto.randomUUID();
// A 390-pixel phone leaves 374 pixels for the slide.
const SLIDE = 374;
const point = 960 / SLIDE;

const chart: Extract<SlideVisual, { kind: "chart" }> = {
  kind: "chart",
  chartType: "bar",
  title: "Synthetic sample",
  yLabel: "Units",
  categories: ["Alpha", "Bravo", "Charlie"],
  series: [
    { name: "First", values: [10, 25, 30] },
    { name: "Second", values: [12, 18, 9] },
  ],
};
const table: SlideVisual = { kind: "table", header: ["Name", "Count"], rows: [["Alpha", "1"]] };
const diagram: SlideVisual = {
  kind: "diagram",
  structure: "process",
  labels: ["One", "Two"],
  links: [{ from: 0, to: 1 }],
};

let sheet: HTMLStyleElement;
function screenSize(size: "phone" | "desktop") {
  const phone = size === "phone";
  // jsdom is always 1024 pixels wide in media queries, so switch the phone rules on by hand.
  expect(slideStyles).toContain("@media (width < 640px)");
  sheet.textContent = phone ? slideStyles.replace("(width < 640px)", "screen") : slideStyles;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("639px") && phone,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}
beforeEach(() => {
  sheet = document.head.appendChild(document.createElement("style"));
  screenSize("phone");
});
afterEach(() => {
  sheet.remove();
  setWorkspaceUser(null);
  vi.unstubAllGlobals();
});

const withVisual = (visual: SlideVisual): SlideDoc => ({
  id: uuid(),
  title: "Synthetic slide",
  layout: "titleAndContent",
  body: "Placeholder text.",
  sourceReferences: [],
  visual,
});

function open(initial: SlideDoc) {
  let current = initial;
  function Test() {
    const [slide, set] = useState(initial);
    return (
      <Canvas
        slide={slide}
        theme="academic-clean"
        update={(change) => {
          current = change(current);
          set(current);
        }}
      />
    );
  }
  render(<Test />);
  return () => current.boxes;
}

const button = (name: string) => screen.getByRole("button", { name });
const frame = (role = "visual") =>
  document.querySelector<HTMLElement>(`.slide-frame[data-role="${role}"]`)!;
/** The saved position in slide points, read from the frame on screen. */
const rect = (el: HTMLElement) => {
  const [x, y, width, height] = [el.style.left, el.style.top, el.style.width, el.style.height].map(
    (side) => parseFloat(side) * 9.6,
  );
  return { x: x!, y: y!, width: width!, height: height! };
};

/** Drags with one finger, or a mouse, by a distance in screen pixels. */
function drag(from: Element, dx: number, dy: number, width = SLIDE, pointerType = "touch") {
  const moving = from.closest<HTMLElement>(".slide-frame") ?? frame(selectedRole());
  vi.spyOn(moving.closest("article")!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, width, (width * 9) / 16),
  );
  moving.setPointerCapture = vi.fn();
  const at = { pointerId: 7, pointerType, button: 0, altKey: true };
  fireEvent.pointerDown(from, { ...at, clientX: 100, clientY: 100 });
  expect(moving.setPointerCapture).toHaveBeenCalledWith(7);
  fireEvent.pointerMove(moving, { ...at, clientX: 100 + dx / 2, clientY: 100 + dy / 2 });
  fireEvent.pointerMove(moving, { ...at, clientX: 100 + dx, clientY: 100 + dy });
  fireEvent.pointerUp(moving, { ...at, clientX: 100 + dx, clientY: 100 + dy });
}
const selectedRole = () =>
  document.querySelector<HTMLElement>(".slide-frame[data-selected]")!.dataset.role;

it("draws the phone selection outside every chart label", () => {
  open(withVisual(chart));
  const tap = button("Edit chart");
  fireEvent.click(tap);
  const box = rect(frame());
  const style = getComputedStyle(frame());
  expect(parseFloat(style.outlineWidth)).toBe(1);
  const gap = parseFloat(style.outlineOffset);
  expect(gap).toBeGreaterThanOrEqual(4);
  // Nothing is drawn on the chart itself any more.
  expect(tap.style.borderStyle).toBe("none");
  expect(style.boxShadow).toContain("none");

  const layout = chartLayout(chart, box, slidePresentation.themes["academic-clean"].body.label)!;
  const half = layout.lineHeight / 2;
  const legend = layout.legend.map(({ x, y, width }) => [x, y - half, x + width, y + half]);
  const names = layout.categories.map(({ x, y, lines }) => [
    x,
    y - half,
    x,
    y - half + lines.length * layout.lineHeight,
  ]);
  const ticks = layout.ticks.map(({ y, label }) => [
    layout.plot.x - 8 - label.length * layout.size * 0.6,
    y - half,
    layout.plot.x - 8,
    y + half,
  ]);
  expect([legend.length, names.length]).toEqual([2, 3]);
  const line = gap * point;
  for (const [left, top, right, bottom] of [...legend, ...names, ...ticks]) {
    expect(left! - (box.x - line)).toBeGreaterThanOrEqual(line - 0.1);
    expect(top! - (box.y - line)).toBeGreaterThanOrEqual(line - 0.1);
    expect(box.x + box.width + line - right!).toBeGreaterThanOrEqual(line - 0.1);
    expect(box.y + box.height + line - bottom!).toBeGreaterThanOrEqual(line - 0.1);
  }
});

it.each([
  ["chart", chart],
  ["table", table],
  ["diagram", diagram],
] as [string, SlideVisual][])("moves and resizes a %s by touch on a phone", (kind, visual) => {
  const boxes = open(withVisual(visual));
  fireEvent.click(button("Edit " + kind));
  const start = rect(frame());

  drag(screen.getByTitle("Drag to move Visual"), 0, -10);
  const moved = boxes()!.visual!;
  expect(moved.x).toBeCloseTo(start.x, 1);
  expect(moved.y).toBeCloseTo(start.y - 10 * point, 0);
  expect(moved.width).toBeCloseTo(start.width, 1);

  drag(button("Resize Visual se"), -40, -8);
  const sized = boxes()!.visual!;
  expect([sized.x, sized.y]).toEqual([moved.x, moved.y]);
  expect(sized.width).toBeCloseTo(moved.width - 40 * point, 0);
  expect(sized.height).toBeCloseTo(moved.height - 8 * point, 0);
  // The options stay open through both.
  expect(screen.getByRole("region", { name: "Edit " + kind })).toBeVisible();

  // A drag past the edge stops at the edge of the slide.
  drag(screen.getByTitle("Drag to move Visual"), 900, 900);
  const { right, bottom } = slidePresentation.boxLimits.visual;
  const last = boxes()!.visual!;
  expect([last.x + last.width, last.y + last.height]).toEqual([right, bottom]);
});

it("moves and resizes the statement of a callout by touch", () => {
  const boxes = open({
    id: uuid(),
    title: "Synthetic callout",
    layout: "callout",
    statement: "A synthetic statement.",
    sourceReferences: [],
  });
  act(() => screen.getByRole("textbox", { name: "Callout statement" }).focus());
  const start = rect(frame("statement"));
  drag(button("Resize Callout statement e"), -50, 0);
  drag(screen.getByTitle("Drag to move Callout statement"), 10, 20);
  const next = boxes()!.statement!;
  expect(next.width).toBeCloseTo(start.width - 50 * point, 0);
  expect(next.x).toBeCloseTo(start.x + 10 * point, 0);
  expect(next.y).toBeCloseTo(start.y + 20 * point, 0);
});

it("leaves touches outside the grip and handles to the page", () => {
  const boxes = open(withVisual(chart));
  const tap = button("Edit chart");
  fireEvent.click(tap);
  const at = { pointerId: 3, pointerType: "touch", button: 0 };
  // fireEvent returns false when a handler stops the browser's own response, such as scrolling.
  expect(fireEvent.pointerDown(tap, { ...at, clientX: 90, clientY: 90 })).toBe(true);
  expect(fireEvent.pointerMove(tap, { ...at, clientX: 90, clientY: 30 })).toBe(true);
  fireEvent.pointerUp(tap, at);
  expect(boxes()).toBeUndefined();
  expect(getComputedStyle(tap).touchAction).not.toBe("none");
  // The surfaces that a mouse can drag let a finger through to the slide.
  for (const surface of document.querySelectorAll(".slide-move"))
    expect(getComputedStyle(surface).pointerEvents).toBe("none");
  for (const edge of document.querySelectorAll(".slide-frame .edge"))
    expect(getComputedStyle(edge).display).toBe("none");
  const handles = document.querySelectorAll(".slide-handle");
  expect(handles).toHaveLength(8);
  for (const handle of handles) {
    const { touchAction, pointerEvents } = getComputedStyle(handle);
    expect([touchAction, pointerEvents]).toEqual(["none", "auto"]);
  }
  expect(screen.getByTitle("Drag to move Visual")).toHaveClass("touch-none");
});

/** Starts a touch drag that the test moves and ends itself. */
function hold(from: Element) {
  const moving = frame();
  vi.spyOn(moving.closest("article")!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, SLIDE, (SLIDE * 9) / 16),
  );
  moving.setPointerCapture = vi.fn();
  const at = (x: number, y: number, pointerId = 1) => ({
    pointerId,
    pointerType: "touch",
    button: 0,
    altKey: true,
    clientX: x,
    clientY: y,
  });
  fireEvent.pointerDown(from, at(100, 100));
  return { moving, at };
}

it("keeps a drag going while a second finger touches and leaves", () => {
  const boxes = open(withVisual(chart));
  fireEvent.click(button("Edit chart"));
  const start = rect(frame());
  const { moving, at } = hold(screen.getByTitle("Drag to move Visual"));
  fireEvent.pointerMove(moving, at(100, 80));
  const shown = moving.style.top;
  expect(rect(moving).y).toBeCloseTo(start.y - 20 * point, 0);

  const handle = button("Resize Visual se");
  fireEvent.pointerDown(handle, at(300, 200, 2));
  expect(moving.setPointerCapture).toHaveBeenCalledTimes(1);
  fireEvent.pointerMove(handle, at(340, 240, 2));
  fireEvent.pointerUp(handle, at(340, 240, 2));
  fireEvent.lostPointerCapture(handle, at(340, 240, 2));
  fireEvent.pointerCancel(handle, at(340, 240, 2));
  expect(moving.style.top).toBe(shown);
  expect(boxes()).toBeUndefined();

  fireEvent.pointerMove(moving, at(100, 70));
  fireEvent.pointerUp(moving, at(100, 70));
  expect(boxes()!.visual!.y).toBeCloseTo(start.y - 30 * point, 0);
  expect(boxes()!.visual!.width).toBeCloseTo(start.width, 1);
});

it.each(["pointerCancel", "lostPointerCapture"] as const)(
  "drops the drag when its own finger ends in %s",
  (type) => {
    const boxes = open(withVisual(chart));
    fireEvent.click(button("Edit chart"));
    const top = frame().style.top;
    const { moving, at } = hold(screen.getByTitle("Drag to move Visual"));
    fireEvent.pointerMove(moving, at(100, 80));
    expect(moving.style.top).not.toBe(top);
    fireEvent[type](moving, at(100, 80));
    expect(moving.style.top).toBe(top);
    fireEvent.pointerUp(moving, at(100, 80));
    expect(boxes()).toBeUndefined();
  },
);

it("ignores the wobble of a finger that only touches the grip or a handle", () => {
  const boxes = open(withVisual(chart));
  fireEvent.click(button("Edit chart"));
  for (const target of [screen.getByTitle("Drag to move Visual"), button("Resize Visual se")]) {
    const top = frame().style.cssText;
    const { moving, at } = hold(target);
    for (const [x, y] of [
      [101, 100],
      [103, 103],
      [96, 100],
    ] as const)
      fireEvent.pointerMove(moving, at(x, y));
    expect(moving.style.cssText).toBe(top);
    fireEvent.pointerUp(moving, at(96, 100));
    expect(boxes()).toBeUndefined();
  }
  // Five pixels is a drag, and a small move after that still counts.
  const { moving, at } = hold(screen.getByTitle("Drag to move Visual"));
  const start = rect(moving);
  fireEvent.pointerMove(moving, at(100, 95));
  fireEvent.pointerMove(moving, at(100, 97));
  fireEvent.pointerUp(moving, at(100, 97));
  expect(boxes()!.visual!.y).toBeCloseTo(start.y - 3 * point, 0);
});

it("responds to the first tap after a touch resize", () => {
  const boxes = open(withVisual(chart));
  fireEvent.click(button("Edit chart"));
  drag(button("Resize Visual se"), -40, -8);
  const { y } = boxes()!.visual!;
  const next = button("Move Visual up");
  const at = { pointerId: 8, pointerType: "touch", button: 0 };
  // Nothing left over from the drag stops the browser from turning this tap into a click.
  expect(fireEvent.pointerDown(next, at)).toBe(true);
  expect(fireEvent.pointerUp(next, at)).toBe(true);
  expect(fireEvent.click(next)).toBe(true);
  expect(boxes()!.visual!.y).toBe(y - 10);
});

/** Works out a handle's place in pixels. jsdom fills in the variables but has no sizes. */
function handleBox(handle: HTMLElement, width: number, height: number) {
  const style = getComputedStyle(handle);
  const properties = ["--x", "--y", "--width", "--height", "--dot-x", "--dot-y"];
  const [x, y, w, h, dotX, dotY] = properties.map((name) => {
    const js = style
      .getPropertyValue(name)
      .replaceAll("cqw", ` * ${width / 100}`)
      .replaceAll("cqh", ` * ${height / 100}`)
      .replaceAll("px", "")
      .replaceAll("calc", "");
    const clamp = (low: number, n: number, high: number) => Math.max(low, Math.min(n, high));
    const run = new Function("clamp", "min", "max", "return " + js) as (
      ...tools: unknown[]
    ) => number;
    return run(clamp, Math.min, Math.max);
  }) as [number, number, number, number, number, number];
  return {
    name: handle.dataset.handle!,
    dotX,
    dotY,
    left: x - w / 2,
    right: x + w / 2,
    top: y - h / 2,
    bottom: y + h / 2,
    width: w,
    height: h,
  };
}

/** The handles that show on a selected visual, placed from its top left corner. */
function shownHandles(visual: { width: number; height: number }) {
  const all = Array.from(document.querySelectorAll<HTMLElement>(".slide-handle"));
  expect(all).toHaveLength(8);
  return all
    .map((handle) => handleBox(handle, visual.width / point, visual.height / point))
    .filter((handle) => handle.width && handle.height);
}

it.each([
  ["fills the slide", { x: 0, y: 0, width: 960, height: 494 }],
  ["sits in the top left corner", { x: 0, y: 0, width: 420, height: 300 }],
  ["sits in the bottom right corner", { x: 540, y: 194, width: 420, height: 300 }],
])("keeps whole handles on screen and off the toolbar when a visual %s", (_, visual) => {
  open({ ...withVisual(chart), boxes: { visual } });
  fireEvent.click(button("Edit chart"));
  // The page has eight pixels beside the slide, and the canvas keeps as many below it.
  const reach = 8;
  const canvas = document.querySelector(".ed-slide-canvas")!;
  expect(parseFloat(getComputedStyle(canvas).paddingBottom)).toBe(reach);
  const article = canvas.querySelector("article")!;
  expect(parseFloat(getComputedStyle(article).overflowClipMargin)).toBeGreaterThanOrEqual(reach);

  const x = visual.x / point;
  const y = visual.y / point;
  const shown = shownHandles(visual);
  expect(shown).toHaveLength(8);
  for (const { name, left, right, top, bottom, width, height, dotX, dotY } of shown) {
    expect([width, height], name).toEqual([44, 44]);
    const cx = name.includes("w")
      ? -4
      : name.includes("e")
        ? visual.width / point + 4
        : visual.width / point / 2;
    const cy = name.includes("n")
      ? -4
      : name.includes("s")
        ? visual.height / point + 4
        : visual.height / point / 2;
    expect(dotX, name).toBeCloseTo(Math.max(-x - 3, Math.min(cx, SLIDE - x + 3)));
    expect(dotY, name).toBeCloseTo(Math.max(-y - 3, cy));
    expect(
      Math.min(dotX - left, right - dotX, dotY - top, bottom - dotY),
      name,
    ).toBeGreaterThanOrEqual(4.99);
    expect(x + left, name).toBeGreaterThanOrEqual(-reach - 0.01);
    expect(x + right, name).toBeLessThanOrEqual(SLIDE + reach + 0.01);
    expect(y + top, name).toBeGreaterThanOrEqual(-reach - 0.01);
    expect(y + bottom, name).toBeLessThanOrEqual((SLIDE * 9) / 16 + reach + 0.01);
  }
});

const corners = ["nw", "ne", "se", "sw"];
it.each([
  // Corners move inwards at the edge of the slide and would cover these side handles.
  ["a narrow visual at the left edge", { x: 0, y: 160, width: 180, height: 300 }, ["e", "w"]],
  ["a low visual at the top edge", { x: 180, y: 0, width: 600, height: 180 }, ["n", "s"]],
  ["a narrow visual at the right edge", { x: 780, y: 100, width: 180, height: 300 }, ["e", "w"]],
  // The same sizes away from the edges keep all of their handles.
  ["a narrow visual inside the slide", { x: 390, y: 100, width: 180, height: 300 }, "nsew"],
  ["a low visual inside the slide", { x: 180, y: 150, width: 600, height: 180 }, "nsew"],
  ["the smallest visual", { x: 400, y: 200, width: 120, height: 60 }, []],
] as const)(
  "shows only the side handles that fit between the corners of %s",
  (_, visual, sides) => {
    open({ ...withVisual(table), boxes: { visual } });
    fireEvent.click(button("Edit table"));
    const shown = shownHandles(visual);
    expect(shown.map(({ name }) => name).sort()).toEqual([...corners, ...sides].sort());
    for (const side of shown.filter(({ name }) => !corners.includes(name))) {
      expect([side.width, side.height]).toEqual([44, 44]);
      for (const corner of shown.filter(({ name }) => corners.includes(name))) {
        const apart =
          side.right <= corner.left + 0.02 ||
          corner.right <= side.left + 0.02 ||
          side.bottom <= corner.top + 0.02 ||
          corner.bottom <= side.top + 0.02;
        expect(apart, side.name + " and " + corner.name).toBe(true);
      }
    }
  },
);

it("moves and resizes a visual on a phone without dragging", () => {
  const boxes = open(withVisual(table));
  fireEvent.click(button("Edit table"));
  const start = rect(frame());
  fireEvent.click(button("Move Visual up"));
  expect(boxes()!.visual!.y).toBeCloseTo(start.y - 10, 0);
  expect(screen.getByText(/^Position .* points\.$/)).toBeInTheDocument();

  const resize = button("Resize");
  fireEvent.click(resize);
  expect(resize).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(button("Make Visual narrower"));
  fireEvent.click(button("Make Visual shorter"));
  expect(boxes()!.visual!.width).toBeCloseTo(start.width - 10, 0);
  expect(boxes()!.visual!.height).toBeCloseTo(start.height - 10, 0);

  const move = button("Move Visual");
  act(() => move.focus());
  const { x } = boxes()!.visual!;
  fireEvent.keyDown(move, { key: "ArrowRight" });
  expect(boxes()!.visual!.x).toBe(x + 4);
});

it("keeps the desktop frame, its edges and its handles", () => {
  screenSize("desktop");
  const boxes = open(withVisual(table));
  act(() => screen.getByLabelText("Header 1").focus());
  const style = getComputedStyle(frame());
  expect(getComputedStyle(frame().querySelector(".slide-move")!).zIndex).toBe("4");
  expect(style.outlineOffset).not.toBe("4px");
  expect(style.boxShadow).toContain("none");
  expect(style.outlineWidth).toBe("1px");
  const edge = frame().querySelector(".edge.n")!;
  expect(getComputedStyle(edge).pointerEvents).toBe("auto");
  expect(screen.queryByRole("button", { name: "Move Visual up" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Edit table" })).toBeNull();

  const start = rect(frame());
  drag(edge, 0, -20, 960, "mouse");
  drag(button("Resize Visual e"), -60, 0, 960, "mouse");
  expect(boxes()!.visual!.y).toBeCloseTo(start.y - 20, 0);
  expect(boxes()!.visual!.width).toBeCloseTo(start.width - 60, 0);
  expect(boxes()!.visual!.height).toBeCloseTo(start.height, 0);
});

it("saves a touch move and shows it again after a reload", async () => {
  setWorkspaceUser(uuid());
  const id = uuid();
  let stored: SlideDeck = SlideDeckSchema.parse({
    id,
    title: "Synthetic deck",
    theme: "academic-clean",
    aspectRatio: "16:9",
    sourceReferences: [],
    sections: [
      {
        id: uuid(),
        title: "Part",
        sourceReferences: [],
        slides: [
          {
            ...withVisual(chart),
            body: {
              blocks: [
                { type: "paragraph", inlines: [{ type: "text", text: "Placeholder text." }] },
              ],
            },
          },
        ],
      },
    ],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url).replace("/api/v1/", "");
      if (init?.method === "PUT")
        stored = SlideDeckSchema.parse(JSON.parse(String(init.body as string)));
      if (path.startsWith("slides/" + id)) return documentResponse(stored);
      if (path === "courses") return Response.json({ courses: [] });
      if (path === "assessments") return Response.json([]);
      if (path === "slides/generation/options") return Response.json(false);
      if (path === "slides")
        return Response.json({
          decks: [
            {
              id,
              title: "Synthetic deck",
              status: "draft",
              themeId: "academic-clean",
              courseCode: null,
              slideCount: 1,
              createdAt: null,
              updatedAt: null,
            },
          ],
        });
      if (path === "sources") return Response.json({ sources: [] });
      throw new Error("Unexpected fetch: " + path);
    }),
  );
  const load = () =>
    render(
      <MemoryRouter initialEntries={["/slides/" + id]}>
        <UploadProvider>
          <Routes>
            <Route path="/slides/:id" element={<SlidesEditor />} />
          </Routes>
        </UploadProvider>
      </MemoryRouter>,
    );
  load();
  fireEvent.click(await screen.findByRole("button", { name: "Edit chart" }));
  drag(screen.getByTitle("Drag to move Visual"), 0, -10);
  drag(button("Resize Visual se"), -40, 0);
  fireEvent.click(button("Save"));
  const saved = () => stored.sections[0]!.slides[0]!.boxes?.visual;
  await waitFor(() => expect(saved()).toBeDefined());

  cleanup();
  load();
  await screen.findByRole("button", { name: "Edit chart" });
  const shown = rect(frame());
  for (const side of ["x", "y", "width", "height"] as const)
    expect(shown[side]).toBeCloseTo(saved()![side], 1);
});
