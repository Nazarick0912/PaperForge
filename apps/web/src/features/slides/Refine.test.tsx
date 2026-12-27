import { MemoryRouter, Route, Routes } from "react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { documentResponse } from "../../tests/document-response";
import {
  SlideDeckSchema,
  type Slide,
  type SlideContent,
  type SlideDeck,
  type SlideVisual,
} from "@paperforge/shared";
import { setWorkspaceUser } from "../../lib/workspace";
import { UploadProvider } from "../../components/studio/Upload";
import { SlidesEditor } from "./index";

type ContentSlide = Extract<Slide, { layout: "titleAndContent" }>;
const id = () => crypto.randomUUID();
const deckId = id();
const documentId = id();
const segmentId = id();
const sourceReferences = [{ documentId, segmentId }];
const list = (points: string[]): SlideContent => ({
  blocks: [
    { type: "unorderedList", items: points.map((t) => ({ inlines: [{ type: "text", text: t }] })) },
  ],
});
const table: SlideVisual = {
  kind: "table",
  header: ["Step", "Task"],
  rows: [
    ["One", "Draft"],
    ["Two", "Review"],
  ],
};
const links = [
  { from: 0, to: 1 },
  { from: 1, to: 2 },
];
const labels = ["Draft", "Review", "Publish"];
const flow: SlideVisual = { kind: "diagram", structure: "process", labels, links };
const cycle: SlideVisual = {
  kind: "diagram",
  structure: "cycle",
  labels,
  links: [...links, { from: 2, to: 0 }],
};
const wording = ["Shorten", "Add an example", "Simplify language", "Improve wording"];

let slide: ContentSlide;
let saved: SlideDeck[];
let reply: (request: { selected: ContentSlide[] }) => Response;
const requests: Record<string, unknown>[] = [];

beforeEach(() => {
  setWorkspaceUser(id());
  saved = [];
  requests.length = 0;
  slide = {
    id: id(),
    outlineSlideId: id(),
    title: "Workflow",
    layout: "titleAndContent",
    body: list(["Draft the plan, then review it", "Publish after review"]),
    speakerNotes: "Ask for examples",
    sourceReferences,
    boxes: { title: { x: 60, y: 30, width: 500, height: 80 } },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url).replace("/api/v1/", "").split("?")[0]!;
      if (init?.method === "PUT") {
        saved.push(SlideDeckSchema.parse(JSON.parse(String(init.body))));
        return documentResponse(saved.at(-1));
      }
      const source = { id: documentId, fileName: "Workflow.pdf", format: "pdf", status: "ready" };
      if (path === "courses") return Response.json({ courses: [] });
      if (path === "assessments") return Response.json([]);
      if (path === "slides")
        return Response.json({
          decks: [
            {
              id: deckId,
              title: "Workflow",
              status: "draft",
              themeId: "academic-clean",
              courseCode: null,
              slideCount: 1,
              createdAt: null,
              updatedAt: null,
            },
          ],
        });
      if (path === "slides/generation/options") return Response.json("openai-compatible");
      if (path === "sources")
        return Response.json({
          sources: [
            {
              ...source,
              segmentCount: 1,
              warningCount: 0,
              retainedVisualCount: 0,
              unresolvedVisualCount: 0,
            },
          ],
        });
      if (path === "sources/" + documentId)
        return Response.json({
          source: { ...source, segments: [{ id: segmentId, text: "Draft" }], warnings: [] },
        });
      if (path === "slides/generate-deck") {
        const request = JSON.parse(String(init!.body));
        requests.push(request);
        return reply(request);
      }
      return documentResponse({
        id: deckId,
        outlineId: id(),
        title: "Workflow",
        theme: "academic-clean",
        aspectRatio: "16:9",
        sourceReferences,
        sections: [
          { id: id(), outlineSectionId: id(), title: "Steps", sourceReferences, slides: [slide] },
        ],
      });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setWorkspaceUser(null);
});

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => {
  // A browser presses and focuses before it clicks.
  fireEvent.pointerDown(button(name));
  act(() => button(name).focus());
  fireEvent.click(button(name));
};
async function open() {
  render(
    <MemoryRouter initialEntries={["/slides/" + deckId]}>
      <UploadProvider>
        <Routes>
          <Route path="/slides/:id" element={<SlidesEditor />} />
        </Routes>
      </UploadProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: "Refine" });
}
async function openRefine() {
  click("Refine");
  const panel = within(await screen.findByRole("dialog", { name: "Refine" }));
  await panel.findByLabelText("Or describe the change");
  return panel;
}
function type(text: string) {
  const field = screen.getByLabelText("Or describe the change");
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
}
/** Selects the visual the way a click on the slide does. */
function selectVisual() {
  const cell = document.querySelector<HTMLElement>("[data-visual-overlay] :is(input, textarea)")!;
  fireEvent.pointerDown(cell);
  act(() => cell.focus());
}
const change = (next: Partial<ContentSlide>) => () => Response.json([{ ...slide, ...next }]);

it.each([
  ["the button", undefined, "to-table", table],
  ["a typed request", "make this a comparison table", undefined, table],
  ["the button", undefined, "to-diagram", flow],
  ["a typed request", "turn this into a process diagram", undefined, flow],
])(
  "replaces bullets by %s (%s, %s), and Revert and Undo bring them back",
  async (_from, typed, action, visual) => {
    const takeaway = list(["Review comes before publishing"]);
    reply = change({ visual, body: takeaway });
    await open();
    async function convert() {
      await openRefine();
      if (typed) type(typed);
      else click(action === "to-table" ? "Turn into a table" : "Turn into a diagram");
      await screen.findByRole("button", { name: "Keep" });
    }
    await convert();
    expect(requests[0]).toMatchObject({
      selected: [slide],
      instructions: typed ?? `Turn into a ${action === "to-table" ? "table" : "diagram"}`,
      refine: { selection: "text", ...(action && { action }) },
      theme: "academic-clean",
    });
    expect(screen.getByLabelText("Slide body")).toHaveTextContent("Review comes before publishing");
    expect(button("Visual")).toBeEnabled();
    click("Revert");
    expect(screen.getByLabelText("Slide body")).toHaveTextContent("Draft the plan, then review it");
    expect(button("Add visual")).toBeEnabled();
    expect(saved).toEqual([]);

    await convert();
    click("Keep");
    await waitFor(() => expect(saved).toHaveLength(1));
    // Identity, boxes, citations and notes are unchanged.
    expect(saved[0]!.sections[0]!.slides[0]).toEqual({ ...slide, visual, body: takeaway });
    await waitFor(() => expect(button("Undo")).toBeEnabled());
    click("Undo");
    expect(screen.getByLabelText("Slide body")).toHaveTextContent("Draft the plan, then review it");
    expect(button("Add visual")).toBeEnabled();
    click("Save");
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]!.sections[0]!.slides[0]).toEqual(slide);
  },
);

it("follows the selection and offers a visual no wording options", async () => {
  slide.visual = table;
  await open();
  let panel = await openRefine();
  await panel.findByRole("button", { name: "Improve wording" });
  for (const name of wording) expect(panel.getByRole("button", { name })).toBeVisible();
  expect(panel.getByText("Select the table on the slide to change it.")).toBeVisible();
  fireEvent.keyDown(button("Shorten"), { key: "Escape" });

  selectVisual();
  panel = await openRefine();
  expect(panel.getByText("table")).toBeVisible();
  for (const name of wording) expect(panel.queryByRole("button", { name })).toBeNull();
  const targets = within(panel.getByRole("group", { name: "Change to…" }));
  expect(targets.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Diagram",
    "Bullet points",
  ]);
  expect(panel.getByRole("button", { name: "Simplify" })).toBeVisible();
  // The visual stays selected on the slide too, even after the panel closes.
  fireEvent.keyDown(button("Simplify"), { key: "Escape" });
  expect(document.querySelector('.slide-frame[data-role="visual"][data-selected]')).toBeTruthy();
  panel = await openRefine();
  expect(panel.queryByRole("button", { name: "Shorten" })).toBeNull();
  fireEvent.keyDown(button("Simplify"), { key: "Escape" });

  const body = screen.getByLabelText("Slide body");
  fireEvent.pointerDown(body);
  act(() => body.focus());
  panel = await openRefine();
  expect(panel.getByRole("button", { name: "Shorten" })).toBeVisible();
});

it("selects a table from anywhere in a cell", async () => {
  slide = { ...slide, visual: table };
  await open();
  const padding = document.querySelector<HTMLElement>("[data-visual-overlay] td")!;
  fireEvent.pointerDown(padding);
  act(() => padding.click());
  expect(padding.contains(document.activeElement)).toBe(true);
  const panel = await openRefine();
  expect(panel.getByRole("group", { name: "Change to…" })).toBeTruthy();
  expect(panel.queryByRole("button", { name: "Shorten" })).toBeNull();
});

it("keeps the selection when the visual was selected by its frame, and drops it elsewhere", async () => {
  slide.visual = flow;
  await open();
  act(() => button("Move Visual").focus());
  let panel = await openRefine();
  expect(panel.getByRole("group", { name: "Diagram style" })).toBeVisible();
  fireEvent.keyDown(button("Cycle"), { key: "Escape" });
  const notes = screen.getByLabelText("Speaker notes");
  fireEvent.pointerDown(notes);
  act(() => notes.focus());
  panel = await openRefine();
  expect(panel.getByRole("button", { name: "Shorten" })).toBeVisible();
  expect(panel.queryByRole("group")).toBeNull();
});

it.each<[string, SlideVisual, SlideVisual, string, object]>([
  ["a table to a diagram", table, flow, "Diagram", { action: "to-diagram" }],
  ["a diagram to a table", flow, table, "Table", { action: "to-table" }],
  [
    "a process to a cycle",
    flow,
    cycle,
    "Cycle",
    { action: "diagram-style", diagramStructure: "cycle" },
  ],
])("changes %s in place", async (_name, before, after, label, refine) => {
  slide.visual = before;
  slide.boxes!.visual = { x: 60, y: 180, width: 800, height: 280 };
  reply = change({ visual: after });
  await open();
  selectVisual();
  const panel = await openRefine();
  fireEvent.click(panel.getByRole("button", { name: label }));
  await screen.findByRole("button", { name: "Keep" });
  expect(requests[0]!.refine).toEqual({ selection: "visual", ...refine });
  click("Keep");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]).toEqual({ ...slide, visual: after });
  await waitFor(() => expect(button("Undo")).toBeEnabled());
  click("Undo");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1]!.sections[0]!.slides[0]).toEqual(slide);
});

it("turns a visual back into bullet points and restores it with its box on Undo", async () => {
  slide.visual = table;
  slide.boxes!.visual = { x: 60, y: 180, width: 800, height: 280 };
  reply = () => {
    const { visual: _visual, ...rest } = slide;
    return Response.json([{ ...rest, boxes: { title: slide.boxes!.title }, body: list(["One"]) }]);
  };
  await open();
  selectVisual();
  await openRefine();
  click("Bullet points");
  await screen.findByRole("button", { name: "Keep" });
  click("Keep");
  await waitFor(() => expect(saved).toHaveLength(1));
  const kept = saved[0]!.sections[0]!.slides[0]!;
  expect(kept).not.toHaveProperty("visual");
  expect(kept.boxes).toEqual({ title: slide.boxes!.title });
  await waitFor(() => expect(button("Undo")).toBeEnabled());
  click("Undo");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1]!.sections[0]!.slides[0]).toEqual(slide);
});

it("shows why a conversion failed and leaves the slide unchanged", async () => {
  const message =
    "Couldn't build a verified table because it contained numbers the cited source doesn't support. The slide wasn't changed.";
  reply = () => Response.json({ error: { code: "VALIDATION_ERROR", message } }, { status: 422 });
  await open();
  await openRefine();
  click("Turn into a table");
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  expect(screen.getByLabelText("Slide body")).toHaveTextContent("Draft the plan, then review it");
  expect(button("Add visual")).toBeEnabled();
  expect(button("Undo")).toBeDisabled();
  click("Dismiss");
  expect(button("Refine")).toBeVisible();
  expect(saved).toEqual([]);
});

it("keeps the visual on a wording rewrite even if the answer omits or changes it", async () => {
  slide.visual = table;
  reply = change({ visual: flow, title: "Shorter" });
  await open();
  await openRefine();
  click("Shorten");
  await screen.findByRole("button", { name: "Keep" });
  expect(requests[0]).not.toHaveProperty("refine");
  click("Keep");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]).toEqual({ ...slide, title: "Shorter" });
});

it("adds typed detail to a preset and limits its length", async () => {
  reply = change({ visual: table });
  await open();
  await openRefine();
  const field = screen.getByLabelText("Or describe the change");
  fireEvent.change(field, { target: { value: "a".repeat(1600) } });
  click("Turn into a table");
  expect(screen.getByRole("alert")).toHaveTextContent("Shorten the instruction by 18 characters.");
  fireEvent.change(field, { target: { value: "Use two columns" } });
  click("Turn into a table");
  await screen.findByRole("button", { name: "Keep" });
  expect(requests).toMatchObject([
    { instructions: "Turn into a table\nUse two columns", refine: { action: "to-table" } },
  ]);
});

it.each([
  ["Edit table", table, "Diagram"],
  ["Edit diagram", flow, "Table"],
])("opens the visual options from the first tap on a phone (%s)", async (name, visual, option) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("639px"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  slide.visual = visual;
  await open();
  const tap = button(name);
  fireEvent.pointerDown(tap);
  fireEvent.click(tap, { detail: 1 });
  expect(screen.getByRole("region", { name })).toBeVisible();
  // Closing the sheet on press would move Refine from under the finger.
  fireEvent.pointerDown(button("Refine"));
  expect(screen.getByRole("region", { name })).toBeVisible();
  act(() => button("Refine").focus());
  fireEvent.click(button("Refine"));
  const panel = within(await screen.findByRole("dialog", { name: "Refine" }));
  expect(panel.getByRole("button", { name: option })).toBeVisible();
  expect(panel.queryByRole("button", { name: "Shorten" })).toBeNull();
  fireEvent.pointerDown(panel.getByRole("button", { name: option }));
  expect(screen.getByRole("region", { name })).toBeVisible();
  const notes = screen.getByLabelText("Speaker notes");
  fireEvent.pointerDown(notes);
  expect(screen.queryByRole("region", { name })).toBeNull();
});

it("tabs from a visual through its toolbar to Refine and then to the slide text", async () => {
  slide.visual = table;
  await open();
  selectVisual();
  const insert = button("Insert row at bottom edge");
  act(() => insert.focus());
  fireEvent.keyDown(insert, { key: "Tab" });
  expect(button("Add row")).toHaveFocus();
  const last = button("Remove visual");
  act(() => last.focus());
  expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
  expect(button("Refine")).toHaveFocus();
  // Shift+Tab can go back, because the toolbar is still there.
  expect(last).toBeVisible();
  fireEvent.click(button("Refine"));
  const panel = within(await screen.findByRole("dialog", { name: "Refine" }));
  expect(panel.getByRole("group", { name: "Change to…" })).toBeVisible();
  expect(panel.queryByRole("button", { name: "Shorten" })).toBeNull();
  fireEvent.keyDown(panel.getByRole("button", { name: "Diagram" }), { key: "Escape" });
  expect(button("Refine")).toHaveFocus();
  expect(fireEvent.keyDown(button("Refine"), { key: "Tab", shiftKey: true })).toBe(true);
  // The slide text is not skipped.
  expect(fireEvent.keyDown(button("Refine"), { key: "Tab" })).toBe(false);
  expect(screen.getByLabelText("Slide title")).toHaveFocus();
  // With the text selected, Tab leaves Refine in the usual order.
  act(() => button("Refine").focus());
  expect(fireEvent.keyDown(button("Refine"), { key: "Tab" })).toBe(true);
});

it("asks for an unfinished visual edit to be settled before refining", async () => {
  slide.visual = flow;
  await open();
  selectVisual();
  const label = screen.getByLabelText("Label 1");
  fireEvent.change(label, { target: { value: "" } });
  const reason = "Finish or revert the highlighted visual edit before refining.";
  click("Refine");
  const panel = within(await screen.findByRole("dialog", { name: "Refine" }));
  expect(panel.getByText(reason)).toBeVisible();
  expect(panel.queryByRole("button")).toBeNull();
  expect(label).toHaveValue("");
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Refine" }), { key: "Escape" });

  fireEvent.change(label, { target: { value: "Plan" } });
  await openRefine();
  expect(screen.queryByText(reason)).toBeNull();
  expect(button("Table")).toBeVisible();
  expect(requests).toEqual([]);
});

it("drops a replaced figure's own reference from the slide, section and deck on Keep", async () => {
  const added = { documentId, segmentId: id() };
  const refs = [...sourceReferences, added];
  slide = {
    ...slide,
    sourceReferences: refs,
    visual: {
      kind: "figure",
      assetId: id(),
      citation: added,
      altText: "Workflow",
      citationAdded: true,
    },
  };
  reply = change({ visual: table, sourceReferences });
  await open();
  await openRefine();
  type("turn this into a table");
  await screen.findByRole("button", { name: "Keep" });
  click("Keep");
  await waitFor(() => expect(saved).toHaveLength(1));
  const deck = saved[0]!;
  expect(deck.sections[0]!.slides[0]!.sourceReferences).toEqual(sourceReferences);
  expect(deck.sections[0]!.sourceReferences).toEqual(sourceReferences);
  expect(deck.sourceReferences).toEqual(sourceReferences);
});
