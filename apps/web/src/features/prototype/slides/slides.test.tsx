import "../store/isolateTests";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { slideBank, availableSlides, seedDocs, seedSources } from "../data";
import { getWorkspace } from "../store";
import { restoreWorkspace } from "../store/workspace";
import type { Slide } from "../types";
import {
  changeFigure,
  shortenLabel,
  points,
  draftOutline,
  layoutKeys,
  move,
  refine,
  styles,
  switchLayout,
} from "./deck";
import { SlidesComposer, SlidesEditor } from "./index";

afterEach(() => {
  vi.useRealTimers();
});

it.each(styles)("cites only selected material for %s slides", (style) => {
  for (const source of seedSources) {
    const slides = draftOutline([source], 20, style);
    expect(slides).toHaveLength(Math.min(20, availableSlides([source])));
    expect(new Set(slides.map((s) => s.id)).size).toBe(slides.length);
    for (const slide of slides) {
      expect(slide.citation?.sourceId).toBe(source.id);
      expect(
        source.sections.some(
          (s) => s.page === slide.citation?.page && s.excerpt === slide.citation.snippet,
        ),
      ).toBe(true);
    }
  }
});
it("preserves each original layout and its content across layout changes and serialisation", () => {
  const deck = seedDocs.find((s) => s.kind === "slides")!;
  for (const slide of deck.slides) {
    const converted = layoutKeys.reduce(
      (s, layout) => switchLayout(s, layout, "binary-search-tree"),
      slide,
    );
    const restored = switchLayout(
      JSON.parse(JSON.stringify(converted)),
      slide.layout,
      "binary-search-tree",
    );
    expect(restored).toMatchObject(slide);
  }
});
it("retains slide identity, notes and sources when refining or moving", () => {
  const slides = draftOutline(seedSources.slice(0, 2), 5, "Lecture");
  expect(new Set(slides.map((s) => s.citation?.sourceId)).size).toBe(2);
  const first = slides[0]!;
  expect(move(slides, 0, 3)[3]).toBe(first);
  expect(move(slides, 0, -1)).toEqual(slides);
  for (const action of ["shortened", "simplified", "withExample", "diagram"] as const) {
    const result = refine(first, action, "weighted-graph", "", seedSources[0]);
    expect(result).not.toEqual(first);
    expect(result).toMatchObject({ id: first.id, notes: first.notes, citation: first.citation });
  }
});
it("creates exactly the revised outline, including ordering and layout choices", () => {
  vi.useFakeTimers();
  render(
    <MemoryRouter initialEntries={["/prototype/slides/new?source=graphs"]}>
      <Routes>
        <Route path="/prototype/slides/new" element={<SlidesComposer />} />
        <Route path="/prototype/slides/:id" element={<span>Ready</span>} />
      </Routes>
    </MemoryRouter>,
  );
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  expect(screen.getByLabelText("Title")).toHaveValue(
    seedSources.find((source) => source.id === "graphs")?.title,
  );
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Network design" } });
  click("Draft 8 slides");
  expect(screen.getByLabelText("Title 1")).toHaveValue("Network design");
  fireEvent.change(screen.getByLabelText("Title 1"), { target: { value: "Design a network" } });
  fireEvent.change(screen.getByLabelText("Layout 1"), { target: { value: "callout" } });
  click("Move slide 1 down");
  click("Remove slide 8");
  click("Create slides");
  for (let i = 0; i < 4; i++) act(() => vi.advanceTimersByTime(1250));
  const deck = getWorkspace().docs[0];
  if (deck?.kind !== "slides") throw new Error("No slide deck generated");
  expect(deck.title).toBe("Network design");
  expect(deck.slides).toHaveLength(7);
  expect(deck.slides[1]).toMatchObject({
    title: "Design a network",
    layout: "callout",
    citation: { sourceId: "graphs" },
  });
});
it("offers diagram conversion only for other layouts and a figure picker only for diagrams", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/slides/campus"]}>
      <Routes>
        <Route path="/prototype/slides/:id" element={<SlidesEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  const refine = screen.getByRole("button", { name: "Refine" });
  const figure = () => screen.queryByRole("button", { name: "Figure" });
  const conversion = () =>
    within(screen.getByRole("dialog", { name: "Refine" })).queryByRole("button", {
      name: "Turn into a diagram",
    });
  expect(figure()).toBeNull();
  fireEvent.click(refine);
  expect(conversion()).toBeVisible();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  const deck = seedDocs.find((doc) => doc.kind === "slides" && doc.id === "campus");
  if (deck?.kind !== "slides") throw new Error("Expected the campus deck");
  const index = deck.slides.findIndex((slide) => slide.layout === "diagram");
  fireEvent.click(
    screen.getByRole("button", { name: "Slide " + (index + 1) + ", " + deck.slides[index]!.title }),
  );
  expect(figure()).toBeVisible();
  fireEvent.click(refine);
  expect(conversion()).toBeNull();
});
it("reorders from the keyboard, deletes the selection and restores it on undo", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/slides/campus"]}>
      <Routes>
        <Route path="/prototype/slides/:id" element={<SlidesEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  const count = () => screen.getAllByRole("button", { name: /^Slide \d+,/ }).length;
  fireEvent.keyDown(window, { key: "ArrowDown", altKey: true });
  expect(screen.getByRole("button", { name: "Slide 2, Connecting a campus" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete slide" }));
  expect(count()).toBe(9);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(count()).toBe(10);
});

it("adds a bank example without losing a revised title or custom bullet", () => {
  const deck = seedDocs.find((d) => d.kind === "slides" && d.id === "campus");
  if (deck?.kind !== "slides") throw Error("Expected a deck");
  const slide = deck.slides.find((s) => s.layout === "diagram")!;
  const edited = {
    ...slide,
    title: "Updated route",
    points: ["Start at the library.", ...slide.points.slice(1)],
  };
  const next = refine(edited, "withExample", "weighted-graph", "");
  expect(next).toMatchObject({
    ...edited,
    points: [...edited.points, "From A, AC costs 2 and AB costs 4."],
  });
});
it("uses evidence from the cited section for an unrecognised slide", () => {
  const citation = { sourceId: "custom", page: 2, snippet: "An extra edge creates a cycle." };
  const next = refine(
    { layout: "bullets", bullets: ["Trees"], id: "a", title: "Topology", notes: "", citation },
    "withExample",
    "weighted-graph",
    "",
  );
  expect(next).toMatchObject({ bullets: ["Trees", citation.snippet] });
});
it.each(["bullets", "diagram"] as const)("keeps the comparison clear in %s", (layout) => {
  const source = seedSources.find((s) => s.id === "graphs")!;
  const slide = draftOutline([source], 4, "Lecture").find((s) => s.layout === "two-column")!;
  const flat = switchLayout(slide, layout, "weighted-graph");
  expect(flat).toMatchObject({
    [layout === "bullets" ? "bullets" : "points"]: [
      "Count one hop per link.",
      "Breadth-first search visits sites in layers.",
      "The direct route always wins on hops.",
      "Add the weights along each route.",
      "Use Dijkstra’s algorithm when all costs are non-negative.",
      "A detour can cost less.",
    ],
  });
  expect(switchLayout(flat, "two-column", "weighted-graph")).toMatchObject(slide);
});

it("selects the linked slide and keeps its citation page and selection in navigation", () => {
  function Address() {
    return <output>{useLocation().search}</output>;
  }
  render(
    <MemoryRouter initialEntries={["/prototype/slides/campus?slide=as2"]}>
      <Address />
      <Routes>
        <Route path="/prototype/slides/:id" element={<SlidesEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.getByRole("button", { name: /Slide [0-9]+, Read the network/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "Source p. 3" }));
  expect(screen.getByRole("link", { name: "Open source" })).toHaveAttribute(
    "href",
    "/prototype/sources?open=graphs&page=3",
  );
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Slide 3, What makes a route best?" }));
  expect(screen.getByText("?slide=as3")).toBeInTheDocument();
});

it("cancels native Backspace when removing an empty middle bullet", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/slides/campus"]}>
      <Routes>
        <Route path="/prototype/slides/:id" element={<SlidesEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Slide 5,/ }));
  const third = screen.getByLabelText("Bullet 3").textContent;
  fireEvent.keyDown(screen.getByLabelText("Bullet 2"), { key: "Enter" });
  expect(screen.getByLabelText("Bullet 3")).toHaveFocus();
  expect(screen.getByLabelText("Bullet 4").textContent).toBe(third);
  expect(fireEvent.keyDown(screen.getByLabelText("Bullet 3"), { key: "Backspace" })).toBe(false);
  expect(screen.getByLabelText("Bullet 2")).toHaveFocus();
  expect(screen.getByLabelText("Bullet 3").textContent).toBe(third);
});

it("carries the latest edits through every layout, remembering only layout details", () => {
  const deck = seedDocs.find((d) => d.kind === "slides" && d.id === "campus");
  if (deck?.kind !== "slides") throw Error();
  const original = deck.slides.find((s) => s.layout === "diagram")!;
  const flat = switchLayout(original, "bullets", "weighted-graph");
  if (flat.layout !== "bullets") throw Error();
  flat.bullets[0] = "Meet at the library.";
  const columns = switchLayout(flat, "two-column", "weighted-graph");
  if (columns.layout !== "two-column") throw Error();
  columns.rightHeading = "Other routes";
  columns.right[0] = "Use the stairway.";
  const title = switchLayout(columns, "title", "weighted-graph");
  const result = switchLayout(
    switchLayout(title, "callout", "weighted-graph"),
    "diagram",
    "binary-search-tree",
  );
  expect(result).toMatchObject({
    figureId: original.figureId,
    caption: original.caption,
    points: [...columns.left, ...columns.right],
  });
  expect(switchLayout(result, "two-column", "weighted-graph")).toMatchObject(columns);
});
it("adds only the authored discussion and declines unrelated requests", () => {
  const deck = seedDocs.find((d) => d.kind === "slides" && d.id === "campus");
  if (deck?.kind !== "slides") throw Error();
  const original = deck.slides.find((s) => s.id === "as2")!;
  const next = refine(
    original,
    "simplified",
    "weighted-graph",
    "add a discussion question about the cost of the link between A and B",
  );
  expect(next.notes).toMatch(/cost.*A.*B/);
  expect(next.notes).not.toContain("add a discussion");
  expect({ ...next, notes: original.notes }).toEqual(original);
  for (const hint of [
    "rewrite this slide about medieval pottery",
    "translate to Malay",
    "add a question about pottery",
  ])
    expect(refine(original, "simplified", "weighted-graph", hint)).toBe(original);
});

it("shortens only unchanged points, preserves edits on additions and declines a second pass", () => {
  const row = slideBank("algorithms").find((s) => s.id === "as2")!;
  if (row.layout !== "diagram") throw Error("Expected the network diagram");
  const edited = { ...row, points: ["Lecturer correction", ...row.points.slice(1)] };
  const next = refine(edited, "shortened", "weighted-graph", "");
  expect(points(next)).toEqual(["Lecturer correction", ...row.short!.slice(1)]);
  expect(shortenLabel(edited, next)).toBe("Shortened 2 of 3 points");
  expect(refine(next, "shortened", "weighted-graph", "")).toBe(next);
  expect(refine(edited, "simplified", "weighted-graph", "")).toBe(edited);
  expect(points(refine(edited, "withExample", "weighted-graph", "")).slice(0, 3)).toEqual(
    edited.points,
  );
});

function openSlide(id: string) {
  return render(
    <MemoryRouter initialEntries={["/prototype/slides/campus?slide=" + id]}>
      <Routes>
        <Route path="/prototype/slides/:id" element={<SlidesEditor />} />
      </Routes>
    </MemoryRouter>,
  );
}

it("drops an empty point on blur without leaving a marker in any read-only view", () => {
  vi.useFakeTimers();
  const view = openSlide("as5");
  const first = screen.getByLabelText("Bullet 1");
  const list = first.closest("ul")!;
  const initial = list.children.length;
  const printed = document.querySelectorAll(".pf-handout li").length;
  fireEvent.keyDown(first, { key: "Enter" });
  expect(list.children.length).toBe(initial + 1);
  expect(document.querySelectorAll(".pf-handout li")).toHaveLength(printed);
  fireEvent.blur(screen.getByLabelText("Bullet 2"));
  act(() => vi.advanceTimersByTime(0));
  expect(list.children.length).toBe(initial);
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  const original = "An edited point that must come back";
  first.textContent = original;
  fireEvent.input(first);
  first.textContent = " ";
  fireEvent.input(first);
  act(() => vi.advanceTimersByTime(1200));
  fireEvent.blur(first);
  act(() => vi.advanceTimersByTime(0));
  expect(list.children.length).toBe(initial - 1);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByLabelText("Bullet 1").textContent).toBe(original);
  expect(list.children.length).toBe(initial);
  view.unmount();
  restoreWorkspace();
  openSlide("as5");
  expect(screen.getByLabelText("Bullet 1").textContent).toBe(original);
});

it.each([
  ["as5", "", 1, 2],
  ["as5", "", 2, 1],
  ["as3", "Left ", 1, 2],
  ["as3", "Left ", 2, 1],
  ["as3", "Right ", 1, 2],
  ["as3", "Right ", 2, 1],
] as const)(
  "keeps the focused row in %s (%sremove %i, focus %i)",
  (slide, prefix, remove, focus) => {
    vi.useFakeTimers();
    openSlide(slide);
    const field = (i: number) => screen.getByLabelText(prefix + "Bullet " + i);
    const target = field(focus);
    const text = target.textContent;
    const cleared = field(remove);
    act(() => cleared.focus());
    cleared.textContent = "";
    fireEvent.input(cleared);
    act(() => target.focus());
    act(() => vi.advanceTimersByTime(0));
    expect(target).toHaveFocus();
    expect(target.textContent).toBe(text);
    const position = focus > remove ? focus - 1 : focus;
    expect(field(position)).toBe(target);
    target.textContent = "Corrected point";
    fireEvent.input(target);
    expect(field(position)).toHaveTextContent("Corrected point");
  },
);

it("declines old diagram material even after switching layouts", () => {
  const deck = seedDocs.find((d) => d.id === "campus");
  if (deck?.kind !== "slides") throw Error();
  const original = deck.slides[1]!;
  if (original.layout !== "diagram") throw Error();
  const changed = { ...original, figureId: "delivery-fees" as const };
  for (const slide of [changed, switchLayout(changed, "bullets", "weighted-graph")]) {
    for (const mode of ["withExample", "simplified", "shortened"] as const)
      expect(refine(slide, mode, "weighted-graph", "")).toBe(slide);
    expect(refine(slide, "simplified", "weighted-graph", "Add a discussion question")).toBe(slide);
  }
});

it("declines the converted slide's old example after changing its figure", () => {
  const deck = seedDocs.find((d) => d.id === "campus");
  if (deck?.kind !== "slides") throw Error();
  const original = deck.slides.find((s) => s.id === "as5")!;
  const source = seedSources.find((s) => s.id === "graphs");
  const converted = refine(original, "diagram", "weighted-graph", "", source);
  if (converted.layout !== "diagram") throw Error("Expected a converted diagram");
  expect(refine(converted, "withExample", "weighted-graph", "", source)).not.toBe(converted);
  const changed = changeFigure(converted, "delivery-fees", source);
  for (const layout of ["diagram", "bullets"] as const) {
    const reloaded: Slide = JSON.parse(
      JSON.stringify(switchLayout(changed, layout, "weighted-graph")),
    );
    expect(refine(reloaded, "withExample", "delivery-fees", "", source)).toBe(reloaded);
  }
  const restored = changeFigure(changed, "weighted-graph", source);
  expect(refine(restored, "withExample", "weighted-graph", "", source)).not.toBe(restored);
});

it("keeps custom captions and notes and lets lecturers dismiss the figure warning", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/slides/campus?slide=as2"]}>
      <Routes>
        <Route path="/prototype/slides/:id" element={<SlidesEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  const notes = screen.getByLabelText("Speaker notes");
  const original = notes.textContent;
  const caption = screen.getByLabelText("Caption");
  caption.textContent = "My caption";
  fireEvent.input(caption);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Figure");
  fireEvent.click(screen.getByRole("button", { name: /Delivery fees/ }));
  expect(caption).toHaveTextContent("My caption");
  expect(notes).toHaveValue(original);
  const warning = /These notes were written for the previous figure/;
  expect(screen.getByText(warning)).toBeVisible();
  click("Dismiss");
  expect(screen.queryByText(warning)).toBeNull();
  click("Refine");
  click("Add an example");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This slide's figure has changed, so there's no ready example for it.",
  );
});
