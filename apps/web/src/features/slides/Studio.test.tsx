import { MemoryRouter, Routes, Route, useLocation, type Location } from "react-router";
import {
  act,
  render,
  renderHook,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { documentResponse } from "../../tests/document-response";
import {
  SlideDeckSchema,
  SlideOutlineSchema,
  type SlideDeck,
  type SlideContent,
  type SlideOutline,
} from "@paperforge/shared";
import { getWorkspace, reload, setWorkspaceUser, useLibrary } from "../../lib/workspace";
import { Toaster } from "../../components/studio";
import { UploadProvider } from "../../components/studio/Upload";
import { mockUploads } from "../../tests/background-uploads";
import { withVisual } from "./visualHelpers";
import { restoreParts, writeDeck } from "./writeDeck";
import { SlidesComposer, SlidesEditor, SlidesHub } from "./index";

const id = () => crypto.randomUUID();
const documentId = id(),
  segmentId = id(),
  sourceReferences = [{ documentId, segmentId }];
const sectionId = id(),
  outlineId = id(),
  planId = id(),
  deckId = id(),
  slideId = id();
const outline = {
  id: outlineId,
  title: "Networks",
  sourceReferences,
  sections: [
    {
      id: sectionId,
      title: "Paths",
      sourceReferences,
      slides: [
        {
          id: planId,
          title: "Finding a path",
          summary: "Visit a vertex",
          layout: "titleAndContent",
          sourceReferences,
        },
      ],
    },
  ],
};
const body = (text: string): SlideContent => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
});
const deck = SlideDeckSchema.parse({
  id: deckId,
  outlineId,
  title: "Networks",
  theme: "warm-editorial",
  aspectRatio: "16:9",
  sourceReferences,
  sections: [
    {
      id: id(),
      outlineSectionId: sectionId,
      title: "Paths",
      sourceReferences,
      slides: [
        {
          id: slideId,
          outlineSlideId: planId,
          title: "Finding a path",
          layout: "titleAndContent",
          body: body("Visit a vertex"),
          speakerNotes: "Ask for examples",
          sourceReferences,
        },
      ],
    },
  ],
});
const slide = deck.sections[0]!.slides[0]!;
/** Answers a request for some or all of the slides in an outline. */
function writeSlides({ outline, theme }: { outline: SlideOutline; theme: SlideDeck["theme"] }) {
  const sections = outline.sections.map(({ id: outlineSectionId, title, slides }) => ({
    id: id(),
    outlineSectionId,
    title,
    sourceReferences,
    slides: slides.map((row) => ({
      id: id(),
      outlineSlideId: row.id,
      title: row.title,
      sourceReferences: row.sourceReferences,
      ...(row.layout === "twoColumn"
        ? {
            layout: row.layout,
            leftColumn: { content: body("A") },
            rightColumn: { content: body("B") },
          }
        : { layout: "titleAndContent", body: body(row.summary ?? row.title) }),
    })),
  }));
  return SlideDeckSchema.parse({ ...deck, id: deckId, outlineId: outline.id, theme, sections });
}
let saved: SlideDeck[], evidence: string, enabled: boolean, failSave: boolean;
let generationEligible: boolean | undefined;
const fetcher = vi.fn<typeof fetch>();
const error = (message: string) =>
  Response.json({ error: { code: "HTTP_ERROR", message } }, { status: 409 });
beforeEach(() => {
  setWorkspaceUser(id());
  saved = [];
  generationEligible = undefined;
  enabled = true;
  failSave = false;
  evidence = "Walk through each edge.";
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (url, init) => {
      const path = String(url).replace("/api/v1/", "");
      if (init?.method === "PUT") {
        const value = SlideDeckSchema.parse(JSON.parse(String(init.body)));
        saved.push(value);
        if (failSave) {
          failSave = false;
          return error("Could not store this deck.");
        }
        return documentResponse(value);
      }
      switch (path) {
        case "courses":
          return Response.json({ courses: [] });
        case "assessments":
          return Response.json([]);
        case "sources":
          return Response.json({
            sources: [
              {
                id: documentId,
                fileName: "Networks.pdf",
                format: "pdf",
                status: "ready",
                segmentCount: 1,
                generationEligible,
                warningCount: 0,
                retainedVisualCount: 0,
                unresolvedVisualCount: 0,
              },
            ],
          });
        case "sources/" + documentId:
          return Response.json({
            source: {
              id: documentId,
              fileName: "Networks.pdf",
              format: "pdf",
              status: "ready",
              segments: [{ id: segmentId, text: evidence }],
              warnings: [],
            },
          });
        case "slides":
          return Response.json({
            decks: [
              {
                id: deckId,
                title: "Networks",
                status: "draft",
                themeId: deck.theme,
                courseCode: null,
                slideCount: 1,
                createdAt: null,
                updatedAt: null,
              },
            ],
          });
        case "slides/" + deckId:
          return documentResponse(deck);
        case "slides/generation/options":
          return Response.json(enabled ? "openai-compatible" : false);
        case "slides/generate-outline":
          return Response.json(outline);
        case "slides/generate-deck":
          return Response.json(
            "selected" in JSON.parse(String(init?.body))
              ? [{ ...slide, title: "A shorter path" }]
              : writeSlides(JSON.parse(String(init?.body))),
          );
        case "slides/refine-wording":
          return Response.json({ summary: "Begin at any vertex." });
        case "slides/" + deckId + "/export.pptx":
          return error("The deck contains characters PowerPoint cannot store.");
        default:
          throw new Error("Unexpected request " + path);
      }
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setWorkspaceUser(null);
});
function open(path = "/slides/" + deckId, key = id(), state?: Record<string, unknown>) {
  return render(
    <MemoryRouter
      initialEntries={[
        {
          pathname: path.split("?")[0],
          search: path.includes("?") ? "?" + path.split("?")[1] : "",
          key,
          state,
        },
      ]}
    >
      <UploadProvider>
        <Routes>
          <Route path="/slides" element={<SlidesHub />} />
          <Route path="/slides/new" element={<SlidesComposer />} />
          <Route path="/slides/:id" element={<SlidesEditor />} />
        </Routes>
      </UploadProvider>
    </MemoryRouter>,
  );
}
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const calls = (path: string) => fetcher.mock.calls.filter(([url]) => String(url).endsWith(path));
const request = (path: string) => JSON.parse(String(calls(path)[0]![1]!.body));

it("saves the approved slide title when a second upload finishes during generation", async () => {
  const uploads = mockUploads(fetcher, [
    { fileName: "Networks.pdf", id: documentId, segmentId },
    { fileName: "Trees.pdf" },
  ]);
  open("/slides/new");
  await uploads.start();
  await uploads.finish(0);
  await uploads.waitForJob(1);
  click("Continue in background");
  await screen.findByRole("button", { name: "Remove Networks.pdf" });

  const fallback = fetcher.getMockImplementation()!;
  let finishDeck!: () => void;
  const writing = new Promise<void>((resolve) => {
    finishDeck = resolve;
  });
  fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith("/generate-deck")) {
      await writing;
      const approved = SlideOutlineSchema.parse(JSON.parse(String(init?.body)).outline);
      return Response.json({
        ...deck,
        sections: [
          {
            ...deck.sections[0],
            slides: [{ ...slide, title: approved.sections[0]!.slides[0]!.title }],
          },
        ],
      });
    }
    return fallback(url, init);
  });
  await waitFor(() => expect(button("Draft outline")).toBeEnabled());
  click("Draft outline");
  await screen.findByText("Edit outline");
  fill("Title 1", "How to trace a path");
  click("Create slides");
  await waitFor(() => expect(calls("generate-deck")).toHaveLength(1));
  const signal = calls("generate-deck")[0]![1]?.signal;

  await uploads.finish(1);
  await screen.findByText("2 documents added.");
  expect(signal?.aborted).toBe(false);
  expect(
    within(screen.getByRole("dialog", { name: "Creating slides" })).getByText(
      "How to trace a path",
    ),
  ).toBeVisible();
  expect(request("generate-deck").sourceReferences).toEqual([{ documentId }]);

  await act(async () => finishDeck());
  await screen.findByLabelText("Speaker notes");
  expect(saved).toHaveLength(1);
  expect(saved[0]?.sections[0]?.slides[0]?.title).toBe("How to trace a path");
});

it("keeps outline edits visible and attaches the waiting source back in deck settings", async () => {
  const uploads = mockUploads(fetcher, [
    { fileName: "Networks.pdf", id: documentId, segmentId },
    { fileName: "Trees.pdf" },
  ]);
  open("/slides/new");
  await uploads.start();
  click("Continue in background");
  await uploads.finish(0);
  await uploads.waitForJob(1);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  await waitFor(() => expect(button("Draft outline")).toBeEnabled());
  click("Draft outline");
  await screen.findByText("Edit outline");
  fill("Title 1", "How to trace a path");

  await uploads.finish(1);
  await screen.findByText("2 documents added.");
  expect(screen.getByLabelText("Title 1")).toHaveValue("How to trace a path");
  expect(button("Create slides")).toBeEnabled();

  click("Back to deck settings");
  await screen.findByRole("button", { name: "Remove Trees.pdf" });
  expect(button("Draft outline")).toBeEnabled();
});

it("sends the edited outline and theme and retries only the failed PUT", async () => {
  failSave = true;
  const fallback = fetcher.getMockImplementation()!;
  let respond!: () => void, finishSave!: () => void;
  const response = new Promise<void>((resolve) => {
    respond = resolve;
  });
  const saving = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith("generate-deck")) await response;
    if (init?.method === "PUT") await saving;
    return fallback(url, init);
  });
  open("/slides/new?source=" + documentId);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  fill("Title", "Networks");
  fill("Course code", "CS 201");
  fill("Topic focus", "Graphs");
  fill("Learning objectives", "Describe paths\nCompare graphs");
  click("Warm Editorial");
  fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
  click("Draft 8 slides");
  await screen.findByText("Edit outline");
  expect(request("generate-outline")).toMatchObject({
    targetSlideCount: 8,
    topicFocus: "Graphs",
    learningObjectives: ["Describe paths", "Compare graphs"],
    preferredTheme: "warm-editorial",
    sourceReferences: [{ documentId }],
  });
  fill("Title 1", "My title");
  fill("Summary 1", "Explain paths");
  fill("Section 1 title", "My section");
  click("Add slide");
  fill("Layout 2", "twoColumn");
  click("Move slide 2 up");
  click("Create slides");
  const dialog = screen.getByRole("dialog", { name: "Creating slides" });
  expect(within(dialog).getByText("My title")).toBeVisible();
  await waitFor(() =>
    expect(within(dialog).getByRole("status")).toHaveTextContent("Writing slides 1–2 of 2"),
  );
  await act(async () => respond());
  await waitFor(() =>
    expect(within(dialog).getByRole("status")).toHaveTextContent("Saving to Slides"),
  );
  expect(screen.getByRole("dialog")).toBe(dialog);
  await act(async () => finishSave());
  await screen.findByText("Could not store this deck.");
  expect(request("generate-deck")).toMatchObject({
    theme: "warm-editorial",
    outline: {
      sections: [
        {
          title: "My section",
          slides: [
            { layout: "twoColumn" },
            { id: planId, title: "My title", summary: "Explain paths", sourceReferences },
          ],
        },
      ],
    },
  });
  click("Try again");
  await screen.findByLabelText("Speaker notes");
  expect(saved[0]).toMatchObject({
    footer: "CS 201",
    theme: "warm-editorial",
    sections: [
      { slides: [{ layout: "twoColumn" }, { title: "My title", outlineSlideId: planId }] },
    ],
  });
  expect(saved[1]).toEqual(saved[0]);
  expect(calls("generate-deck")).toHaveLength(1);
  expect(calls("?courseCode=CS+201&status=draft")).toHaveLength(2);
});

const audiences = [
  "First-year undergraduates",
  "Second-year undergraduates",
  "Third-year undergraduates",
  "Fourth-year undergraduates",
  "Postgraduates",
  "General audience",
];
const options = () =>
  within(screen.getByLabelText("Audience"))
    .getAllByRole<HTMLOptionElement>("option")
    .map((option) => option.value);

it("offers every undergraduate year and sends the chosen one", async () => {
  open("/slides/new?source=" + documentId);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  expect(options()).toEqual(audiences);
  fill("Audience", "Third-year undergraduates");
  click("Draft outline");
  await screen.findByText("Edit outline");
  expect(request("generate-outline").intendedAudience).toBe("Third-year undergraduates");
});

it("shows and sends the new name for a remembered final-year audience", async () => {
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (!String(url).endsWith("generate-outline")) return fallback(url, init);
    const { intendedAudience } = JSON.parse(String(init?.body));
    return Response.json({ ...outline, intendedAudience });
  });
  const path = "/slides/new?source=" + documentId;
  const key = id();
  const remember = () => {
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const entry = sessionStorage.key(i)!;
      const value = sessionStorage.getItem(entry)!;
      sessionStorage.setItem(entry, value.replaceAll("Fourth-year", "Final-year"));
    }
  };
  const settings = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  fill("Audience", "Fourth-year undergraduates");
  settings.unmount();
  remember();
  const restored = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  expect(screen.getByLabelText("Audience")).toHaveValue("Fourth-year undergraduates");
  expect(options()).toEqual(audiences);
  click("Draft outline");
  await screen.findByText("Edit outline");
  expect(request("generate-outline").intendedAudience).toBe("Fourth-year undergraduates");

  // An outline drafted under the old name stays usable.
  restored.unmount();
  remember();
  open(path, key);
  await waitFor(() => expect(button("Create slides")).toBeEnabled());
  click("Create slides");
  await screen.findByLabelText("Speaker notes");
  expect(request("generate-deck").outline.intendedAudience).toBe("Fourth-year undergraduates");
});

it("numbers the open slide and saves an optional footer that follows the course", async () => {
  const fallback = fetcher.getMockImplementation()!;
  const course = {
    description: "",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const courses = ["CS 201", "CS 305"].map((code) => ({ ...course, id: id(), code, title: code }));
  fetcher.mockImplementation(async (url, init) =>
    String(url).endsWith("/courses") ? Response.json({ courses }) : fallback(url, init),
  );
  open();
  await screen.findByLabelText("Speaker notes");
  const shown = () => document.querySelector(".ed-slide-canvas article")!.textContent;
  expect(shown()).toMatch(/Visit a vertex1$/);
  await screen.findByRole("option", { name: "CS 305" });
  fill("Course", "CS 201");
  // Picking a course does not add a footer to a deck without one.
  expect(shown()).toMatch(/Visit a vertex1$/);
  click("Footer");
  fill("Footer text", " CS 201");
  expect(shown()).toMatch(/Visit a vertexCS 2011$/);
  fill("Course", "CS 305");
  expect(shown()).toMatch(/Visit a vertexCS 3051$/);
  click("Save");
  await waitFor(() => expect(saved).toEqual([{ ...deck, footer: "CS 305" }]));
  fill("Footer text", "");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1]).toEqual(deck);
});

it("returns a restored outline to settings when a selected source disappears", async () => {
  const other = id();
  const documents = [documentId, other].map((sourceId, index) => ({
    id: sourceId,
    fileName: "Source " + (index + 1) + ".pdf",
    format: "pdf",
    status: "ready",
    segments: Array.from({ length: 40 }, () => ({ id: id(), text: "A passage" })),
    warnings: [],
  }));
  let available = documents;
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/sources")
      return Response.json({
        sources: available.map(({ segments, warnings, ...source }) => ({
          ...source,
          segmentCount: segments.length,
          warningCount: warnings.length,
          retainedVisualCount: 0,
          unresolvedVisualCount: 0,
        })),
      });
    const source = documents.find((doc) => url === "/api/v1/sources/" + doc.id);
    return source ? Response.json({ source }) : fallback(url, init);
  });
  const path = "/slides/new?source=" + documentId + "&source=" + other;
  const key = id();
  const page = open(path, key);
  await screen.findAllByText("Whole document");
  click("Draft outline");
  await screen.findByText("Edit outline");
  expect(request("generate-outline").sourceReferences).toEqual(
    documents.map((doc) => ({ documentId: doc.id })),
  );
  expect(screen.getByRole("note")).toHaveTextContent("No slide cites Source 2");
  expect(screen.getByRole("note")).not.toHaveTextContent("Source 1");
  page.unmount();
  available = documents.slice(0, 1);
  await reload();
  open(path, key);
  await screen.findByText("Whole document");
  expect(
    screen.getByText("Source selection or settings changed. Draft a new outline."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create slides" })).toBeNull();
  expect(calls("generate-deck")).toHaveLength(0);
});

it("creates a valid blank deck and reuses it after a failed save", async () => {
  failSave = true;
  open("/slides");
  fireEvent.click(await screen.findByRole("button", { name: "New slide deck" }));
  click("Start with a blank deck");
  await screen.findByText("Could not store this deck.");
  click("Retry");
  await screen.findByLabelText("Speaker notes");
  expect(saved[0]).toMatchObject({
    title: "Untitled deck",
    sections: [{ slides: [{ layout: "title", title: "Untitled deck" }] }],
  });
  expect(calls("generate-deck")).toHaveLength(0);
  expect(saved).toEqual([saved[0], saved[0]]);
});

it("preserves associations, supports undo and moves a duplicate into another section", async () => {
  enabled = false;
  open();
  await screen.findByLabelText("Speaker notes");
  expect(screen.queryByRole("button", { name: "Refine" })).toBeNull();
  click("Layout");
  fireEvent.click(screen.getByRole("menuitem", { name: "Title" }));
  click("Change layout");
  expect(screen.queryByLabelText("Slide body")).toBeNull();
  click("Undo");
  const input = screen.getByLabelText("Slide body");
  input.textContent = "- Price $5\n- Price $7";
  fireEvent.input(input);
  fireEvent.keyDown(input, { key: "Escape" });
  click("Duplicate slide");
  click("Slide actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Add section" }));
  fill("Section title", "Practice");
  click("Slide 2, Finding a path");
  fireEvent.keyDown(window, { altKey: true, key: "ArrowDown" });
  click("Slide 2, Untitled");
  click("Delete slide");
  click("Undo");
  click("Slide 2, Untitled");
  click("Delete slide");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections.map((s) => s.title)).toEqual(["Paths", "Practice"]);
  expect(saved[0]!.sections[0]!.outlineSectionId).toBe(sectionId);
  expect(saved[0]!.sections[0]!.slides[0]).toMatchObject({
    outlineSlideId: planId,
    body: {
      blocks: [
        {
          type: "unorderedList",
          items: [{ inlines: [{ text: "Price $5" }] }, { inlines: [{ text: "Price $7" }] }],
        },
      ],
    },
  });
  expect(saved[0]!.sections[1]!.slides[0]!.outlineSlideId).toBeUndefined();
});

it("keeps both kinds of refinement separate from the draft until Keep", async () => {
  open();
  await improve();
  await screen.findByText("Begin at any vertex.");
  expect(request("refine-wording")).toMatchObject({
    summary: "Visit a vertex",
    sourceReferences,
    mode: "openai-compatible",
  });
  click("Revert");
  expect(saved).toEqual([]);
  click("Refine");
  click("Add an example");
  await screen.findByText("A shorter path");
  expect(saved).toEqual([]);
  expect(request("generate-deck")).toMatchObject({
    selected: [slide],
    instructions: "Add an example",
  });
  click("Keep");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]).toEqual({ ...slide, title: "A shorter path" });
});

it("saves current typing by shortcut and keeps original and suggested edits separate", async () => {
  open();
  const input = await screen.findByLabelText("Slide body");
  act(() => input.focus());
  function edit(text: string) {
    const field = screen.getByLabelText("Slide body");
    field.textContent = text;
    fireEvent.input(field);
  }
  edit("Original edit");
  fireEvent.keyDown(input, { key: "s", ctrlKey: true });
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]).toMatchObject({ body: body("Original edit") });
  await improve();
  await screen.findByText("Begin at any vertex.");
  edit("Discard this edit");
  click("Revert");
  expect(screen.getByLabelText("Slide body")).toHaveTextContent("Original edit");
  await improve();
  await screen.findByText("Begin at any vertex.");
  edit("Keep this edit");
  click("Keep");
  await waitFor(() => expect(saved).toHaveLength(2));
  expect(saved[1]!.sections[0]!.slides[0]).toMatchObject({ body: body("Keep this edit") });
});

it("restores the insertion point on undo and redo beside an emoji", async () => {
  open();
  const input = await screen.findByLabelText("Slide body");
  act(() => input.focus());
  input.textContent = "A🍁BCD";
  fireEvent.input(input);
  fireEvent(input, new Event("paperforge:edit-boundary", { bubbles: true }));
  window.getSelection()!.collapse(input.firstChild!.firstChild!, 1);
  fireEvent(
    input,
    new InputEvent("beforeinput", {
      inputType: "insertText",
      data: "X",
      cancelable: true,
      bubbles: true,
    }),
  );
  expect(input.textContent).toBe("AX🍁BCD");
  fireEvent.keyDown(input, { key: "z", ctrlKey: true });
  expect(window.getSelection()!.focusOffset).toBe(1);
  fireEvent.keyDown(input, { key: "y", ctrlKey: true });
  expect(window.getSelection()!.focusOffset).toBe(2);
  fireEvent.keyDown(input, { key: "z", ctrlKey: true });
  fireEvent.keyDown(input, { key: "Backspace" });
  expect(input.textContent).toBe("🍁BCD");
});

it("undoes clearing the title before earlier typing and saves exactly what is visible", async () => {
  open();
  const input = await screen.findByLabelText("Slide body");
  act(() => input.focus());
  input.textContent = "Visit another vertex";
  fireEvent.input(input);
  const title = screen.getByLabelText("Slide title");
  act(() => title.focus());
  window.getSelection()!.selectAllChildren(title);
  fireEvent.keyDown(title, { key: "Backspace" });
  fireEvent.keyDown(title, { key: "z", ctrlKey: true });
  expect(title.textContent).toBe(slide.title);
  expect(input.textContent).toBe("Visit another vertex");
  window.getSelection()!.selectAllChildren(title);
  fireEvent.keyDown(title, { key: "Backspace" });
  fireEvent.keyDown(title, { key: "s", ctrlKey: true });
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(title.textContent).toBe(saved[0]!.sections[0]!.slides[0]!.title);
  act(() => title.blur());
  expect(title.textContent).toBe(saved[0]!.sections[0]!.slides[0]!.title);
});

it("formats the current draft when undo runs while Bold has focus", async () => {
  open();
  const title = await screen.findByLabelText("Slide title");
  act(() => title.focus());
  title.textContent = "Discard this title";
  fireEvent.input(title);
  const input = screen.getByLabelText("Slide body");
  act(() => input.focus());
  window.getSelection()!.selectAllChildren(input);
  fireEvent.keyDown(input, { key: "Tab" });
  const bold = button("Bold");
  expect(bold).toHaveFocus();
  fireEvent.keyDown(bold, { key: "z", ctrlKey: true });
  expect(title.textContent).toBe(slide.title);
  fireEvent.click(bold);
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]).toMatchObject({
    title: slide.title,
    body: { blocks: [{ inlines: [{ text: "Visit a vertex", marks: ["bold"] }] }] },
  });
});

it("formats the restored body if undo changes the field while the toolbar has focus", async () => {
  open();
  const input = await screen.findByLabelText("Slide body");
  act(() => input.focus());
  input.textContent = "Discard this body";
  fireEvent.input(input);
  window.getSelection()!.selectAllChildren(input);
  fireEvent.keyDown(input, { key: "Tab" });
  const bold = button("Bold");
  fireEvent.keyDown(bold, { key: "z", ctrlKey: true });
  fireEvent.click(bold);
  expect(input.querySelector("strong")?.textContent).toBe("Visit a vertex");
});

it("replaces a cleared title after redo", async () => {
  open();
  const title = await screen.findByLabelText("Slide title");
  act(() => title.focus());
  window.getSelection()!.selectAllChildren(title);
  fireEvent.keyDown(title, { key: "Backspace" });
  fireEvent.keyDown(title, { key: "z", ctrlKey: true });
  fireEvent.keyDown(title, { key: "y", ctrlKey: true });
  fireEvent(
    title,
    new InputEvent("beforeinput", {
      inputType: "insertText",
      data: "Energy",
      cancelable: true,
      bubbles: true,
    }),
  );
  expect(title.textContent).toBe("Energy");
});

it("counts physical PowerPoint slides for a local edit before saving", async () => {
  open();
  const input = await screen.findByRole("textbox", { name: "Slide body" });
  input.textContent = Array.from({ length: 30 }, (_, i) => "- Checkpoint " + i).join("\n");
  fireEvent.input(input);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(await screen.findByText(/PPTX page 2 of 2/)).toBeVisible();
  click("Export");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("2 slides")).toBeVisible();
  expect(dialog.getByText(/Slide 1 continues/)).toBeVisible();
  expect(dialog.getByText("PaperForge-Networks.pptx")).toBeVisible();
  click("Cancel");
  expect(saved).toHaveLength(0);
});

it("offers wording for long sources and saves before attempting a download", async () => {
  evidence = "a".repeat(1601);
  open();
  await screen.findByRole("button", { name: "Refine" });
  click("Refine");
  await waitFor(() => expect(calls("sources/" + documentId)).toHaveLength(1));
  expect(await screen.findByText("Improve wording")).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fill("Speaker notes", "Check\u0001this");
  click("Export");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Download" }));
  await screen.findByText(/characters PowerPoint cannot store/);
  expect(saved[0]!.sections[0]!.slides[0]?.speakerNotes).toBe("Check\u0001this");
  expect(screen.getByRole("link", { name: /Check slide 1/ })).toBeVisible();
});

it("releases a cancelled slide request and ignores its late result during a new request", async () => {
  const fallback = fetcher.getMockImplementation()!;
  const requests: ((response: Response) => void)[] = [];
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/refine-wording")
      ? new Promise<Response>((resolve) => requests.push(resolve))
      : fallback(url, init),
  );
  open();
  await screen.findByRole("button", { name: "Refine" });
  click("Duplicate slide");
  click("Slide 1, Finding a path");
  await improve();
  await waitFor(() => expect(requests).toHaveLength(1));
  click("Slide 2, Finding a path");
  click("Slide 1, Finding a path");
  expect(button("Refine")).toBeEnabled();
  expect(button("Undo")).toBeEnabled();
  await improve();
  await waitFor(() => expect(requests).toHaveLength(2));
  await act(async () => requests[0]!(Response.json({ summary: "Stale wording" })));
  expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  expect(button("Undo")).toBeDisabled();
  requests[1]!(Response.json({ summary: "Fresh wording" }));
  await screen.findByText("Fresh wording");
  click("Slide 2, Finding a path");
  fireEvent.click(screen.getByRole("link", { name: "1 suggestion to review" }));
  expect(await screen.findByText("Fresh wording")).toBeVisible();
});

it("locks history shortcuts and buttons during refinement but still saves", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let finish!: (response: Response) => void;
  const refinement = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/refine-wording") ? refinement : fallback(url, init),
  );
  open();
  await screen.findByRole("button", { name: "Refine" });
  fill("Speaker notes", "Edited notes");
  fill("Document title", "Later title");
  click("Undo");
  expect(button("Undo")).toBeEnabled();
  expect(button("Redo")).toBeEnabled();
  await improve();
  expect(button("Undo")).toBeDisabled();
  expect(button("Redo")).toBeDisabled();
  for (const shortcut of [
    { ctrlKey: true, key: "z" },
    { metaKey: true, shiftKey: true, key: "Z" },
    { ctrlKey: true, key: "y" },
  ]) {
    expect(fireEvent.keyDown(window, shortcut)).toBe(false);
    expect(screen.getByLabelText("Speaker notes")).toHaveValue("Edited notes");
    expect(screen.getByLabelText("Document title")).toHaveValue("Networks");
  }
  fireEvent.keyDown(window, { ctrlKey: true, key: "s" });
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]!.speakerNotes).toBe("Edited notes");
  finish(Response.json({ summary: "Begin at any vertex." }));
  await screen.findByRole("button", { name: "Keep" });
  expect(button("Undo")).toBeEnabled();
  expect(button("Redo")).toBeEnabled();
});

it("shows the cited passage for a slide", async () => {
  open();
  await screen.findByLabelText("Speaker notes");
  click("Sources (1)");
  const cited = within(screen.getByRole("dialog", { name: "Sources" }));
  expect(await cited.findByText(evidence)).toBeVisible();
  expect(cited.getByText("Networks.pdf")).toBeVisible();
});

it("keeps one polite save failure in the header flow until retry succeeds", async () => {
  failSave = true;
  open();
  await screen.findByLabelText("Speaker notes");
  fill("Speaker notes", "New notes");
  click("Save");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Could not store this deck.");
  expect(alert).toHaveAttribute("aria-live", "polite");
  expect(alert).toBe(screen.getByRole("banner").lastElementChild);
  expect(["absolute", "fixed"]).not.toContain(getComputedStyle(alert).position);
  click("Retry");
  await screen.findByText("Saved");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("prevents opening an export during slide refinement", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let finishRefinement!: (response: Response) => void;
  const refinement = new Promise<Response>((resolve) => {
    finishRefinement = resolve;
  });
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/refine-wording") ? refinement : fallback(url, init),
  );
  open();
  await improve();
  expect(button("Export")).toBeDisabled();
  const surface = screen.getByRole("article").closest(".ed-review-surface");
  expect(surface).toHaveAttribute("aria-busy", "true");
  expect(surface).toHaveAttribute("inert");
  finishRefinement(Response.json({ summary: "Begin at any vertex." }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("refreshes the slide count and theme when a save detects a newer deck", async () => {
  const fallback = fetcher.getMockImplementation()!;
  const newerDeck = SlideDeckSchema.parse({
    ...deck,
    theme: "academic-clean",
    sections: deck.sections.map((section) => ({
      ...section,
      slides: [...section.slides, { ...slide, id: id(), outlineSlideId: undefined }],
    })),
  });
  let changed = false;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/slides")
      return Response.json({
        decks: [
          {
            id: deckId,
            title: deck.title,
            themeId: changed ? newerDeck.theme : deck.theme,
            slideCount: changed ? 2 : 1,
            courseCode: null,
            status: "draft",
            createdAt: null,
            updatedAt: changed ? "2026-12-02T00:00:00.000Z" : null,
          },
        ],
      });
    if (changed && url === "/api/v1/slides/" + deckId && init?.method !== "PUT")
      return documentResponse(newerDeck, "2026-12-02T00:00:00.000Z");
    return fallback(url, init);
  });
  open();
  const library = renderHook(useLibrary);
  await screen.findByLabelText("Speaker notes");
  fill("Speaker notes", "Local draft");
  changed = true;
  click("Save");
  await screen.findByText("This deck changed since your draft.");
  expect(library.result.current.docs[0]).toMatchObject({
    slideCount: 2,
    themeId: "academic-clean",
  });
  expect(saved).toEqual([]);
});

async function improve() {
  fireEvent.click(await screen.findByRole("button", { name: "Refine" }));
  fireEvent.click(await screen.findByRole("button", { name: "Improve wording" }));
}

it("compares the full slide and speaker notes, and blocks download until review", async () => {
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/generate-deck")
      ? Promise.resolve(Response.json([{ ...slide, title: "Shorter", speakerNotes: "New notes" }]))
      : fallback(url, init),
  );
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Refine" }));
  fireEvent.click(await screen.findByRole("button", { name: "Shorten" }));
  await screen.findByText("Changed");
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("New notes");
  fill("Speaker notes", "My notes");
  fireEvent.click(screen.getByRole("radio", { name: "Original" }));
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("Ask for examples");
  expect(screen.getByLabelText("Speaker notes")).toHaveAttribute("readonly");
  expect(screen.getByRole("button", { name: "Layout" }).closest("[inert]")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Suggested" }));
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("My notes");
  expect(screen.getByRole("img", { name: "Suggestion waiting" })).toBeInTheDocument();
  click("Export");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("link", { name: /rewrite waiting/i })).toBeVisible();
  expect(dialog.getByRole("button", { name: "Download" })).toBeDisabled();
  expect(saved).toHaveLength(0);
});

it("restores a slide's edited suggestion when undoing its section deletion", async () => {
  open();
  render(<Toaster />);
  await screen.findByLabelText("Speaker notes");
  click("Duplicate slide");
  click("Slide actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Add section" }));
  click("Slide 1, Finding a path");
  await improve();
  await screen.findByRole("button", { name: "Keep" });
  fill("Speaker notes", "My revised notes");
  click("Slide 2, Finding a path");
  click("Slide actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete section" }));
  expect(screen.queryByRole("link", { name: "1 suggestion to review" })).toBeNull();
  const removal = screen.getByText("Section removed");
  fireEvent.click(within(removal.parentElement!).getByRole("button", { name: "Undo" }));
  click("Slide 1, Finding a path");
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("My revised notes");
  expect(screen.getByRole("link", { name: "1 suggestion to review" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Keep" })).toBeEnabled();
});

it("keeps custom instructions and presets through a failed wording check and retry", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let failCheck!: (response: Response) => void;
  const check = new Promise<Response>((resolve) => {
    failCheck = resolve;
  });
  let tries = 0;
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/sources/" + documentId) && ++tries === 1 ? check : fallback(url, init),
  );
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Refine" }));
  await screen.findByLabelText("Or describe the change");
  fill("Or describe the change", "Keep all place names.");
  failCheck(error("Evidence unavailable."));
  await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByLabelText("Or describe the change")).toHaveValue("Keep all place names.");
  expect(button("Shorten")).toBeEnabled();
  click("Retry");
  await screen.findByRole("button", { name: "Improve wording" });
  expect(calls("/generation/options")).toHaveLength(1);
  click("Shorten");
  await screen.findByRole("button", { name: "Keep" });
  expect(JSON.stringify(request("generate-deck"))).toContain("Keep all place names.");
});

it("pages through a readable original slide without opening editors", async () => {
  const fallback = fetcher.getMockImplementation()!;
  const long = structuredClone(deck);
  long.sections[0]!.slides[0] = {
    ...slide,
    layout: "titleAndContent",
    body: body("Follow the next edge. ".repeat(115)),
  };
  fetcher.mockImplementation(async (url, init) =>
    String(url).endsWith("/slides/" + deckId) ? documentResponse(long) : fallback(url, init),
  );
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Refine" }));
  click("Shorten");
  await screen.findByRole("radio", { name: "Original" });
  expect(screen.queryByLabelText("Continuation pages")).toBeNull();
  fireEvent.click(await screen.findByRole("radio", { name: "Original" }));
  const page = screen.getByRole("article", { name: "Finding a path" });
  expect(screen.getByLabelText("Section title").parentElement).toContainElement(
    button("Next page"),
  );
  expect(screen.getByLabelText("Continuation pages").closest(".ed-slide-stage")).toBeNull();
  expect(page.closest("[inert]")).toBeNull();
  expect(within(page).queryByRole("button", { name: /Edit/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "+ Subtitle" })).toBeNull();
  fireEvent.keyDown(page, { key: "Enter" });
  fireEvent.paste(page, { clipboardData: { getData: () => "Overwrite" } });
  expect(page).not.toHaveTextContent("Overwrite");
  click("Next page");
  expect(screen.getByText(/PPTX page 2 of/)).toBeVisible();
  click("Previous page");
  click("Revert");
  expect(screen.getByRole("textbox", { name: "Slide title" })).toHaveAttribute(
    "contenteditable",
    "true",
  );
  expect(saved).toHaveLength(0);
});

it("explains missing source text and retries failed slide options", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let failed = false;
  fetcher.mockImplementation(async (url, init) => {
    if (!failed && String(url).endsWith("/generation/options")) {
      failed = true;
      return error("Options unavailable.");
    }
    return fallback(url, init);
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Refine" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByRole("button", { name: "Shorten" });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  click("Add slide");
  fireEvent.click(screen.getByRole("menuitem", { name: "Title" }));
  click("Refine");
  expect(await screen.findByText(/no usable linked text/)).toBeVisible();
});

it("does not offer to rewrite a slide linked only to ineligible material", async () => {
  generationEligible = false;
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Refine" }));
  expect(await screen.findByText(/no usable linked text/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Shorten" })).toBeNull();
});

it("locks the blank deck during the dialog delay and publishes the submitted course", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") await waiting;
    return fallback(url, init);
  });
  open("/slides/new");
  fill("Course code", "CS 201");
  click("Start with a blank deck");
  await waitFor(() => expect(calls("?courseCode=CS+201&status=draft")).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect.soft(screen.getByLabelText("Course code")).toBeDisabled();
  expect.soft(button("Add course")).toBeDisabled();
  fill("Course code", "CS 302");
  finish();
  await screen.findByLabelText("Speaker notes");
  expect(getWorkspace().docs[saved[0]!.id]?.courseCode).toBe("CS 201");
});

it("links to the unfinished section and restores slides and sections after further edits", async () => {
  open();
  render(<Toaster />);
  await screen.findByLabelText("Speaker notes");
  fill("Section title", "");
  click("1 to finish");
  fireEvent.click(screen.getByRole("link", { name: /Section 1 needs a title/ }));
  await waitFor(() => expect(screen.getByLabelText("Section title")).toHaveFocus());
  fill("Section title", "Paths");
  click("Duplicate slide");
  fill("Speaker notes", "Second slide");
  click("Delete slide");
  fill("Speaker notes", "First slide");
  const restore = (text: string) =>
    fireEvent.click(
      within(screen.getByText(text).parentElement!).getByRole("button", { name: "Undo" }),
    );
  restore("Slide removed");
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("First slide");
  click("Slide 2, Finding a path");
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("Second slide");
  click("Slide actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Add section" }));
  fill("Section title", "Summary");
  click("Slide actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete section" }));
  fill("Document title", "Amended");
  restore("Section removed");
  click("Slide 3, Untitled");
  expect(screen.getByLabelText("Section title")).toHaveValue("Summary");
  expect(screen.getByLabelText("Document title")).toHaveValue("Amended");
});

it("dismisses an orphaned slide Undo but preserves both header Undo steps", async () => {
  open();
  render(<Toaster />);
  await screen.findByLabelText("Speaker notes");
  click("Slide actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Add section" }));
  click("Slide 1, Finding a path");
  click("Duplicate slide");
  fill("Speaker notes", "Duplicated");
  click("Delete slide");
  expect(screen.getByText("Slide removed")).toBeVisible();
  click("Slide 1, Finding a path");
  click("Slide actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete section" }));
  expect(screen.queryByText("Slide removed")).toBeNull();
  expect(screen.getByText("Section removed")).toBeVisible();
  fireEvent.click(screen.getByTitle("Undo"));
  expect(button("Slide 2, Untitled")).toBeVisible();
  fireEvent.click(screen.getByTitle("Undo"));
  click("Slide 2, Finding a path");
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("Duplicated");
});

it("stops a clean export when another tab changed the deck", async () => {
  open();
  await screen.findByLabelText("Speaker notes");
  click("Export");
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/slides/" + deckId)
      return documentResponse({ ...deck, title: "New deck" }, "2026-12-23T00:00:00.000Z");
    const response = await fallback(url, init);
    if (url !== "/api/v1/slides") return response;
    const { decks } = await response.json();
    return Response.json({ decks: [{ ...decks[0], updatedAt: "2026-12-23T00:00:00.000Z" }] });
  });
  click("Download");
  expect(await screen.findByText(/changed elsewhere/)).toBeVisible();
  expect(screen.getByText("PaperForge-New-deck.pptx")).toBeVisible();
  expect(saved).toEqual([]);
  expect(calls("/export.pptx")).toHaveLength(0);
});

it("allows confirmation of missing pages after restoring the outline", async () => {
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    const response = await fallback(url, init);
    if (url !== "/api/v1/sources/" + documentId) return response;
    return Response.json({
      ...(await response.json()),
      readiness: {
        state: "needs-check",
        reasons: [
          {
            code: "missing",
            severity: "gap",
            message: "Missing page.",
            location: { unit: "page", numbers: [2] },
          },
        ],
      },
    });
  });
  const path = "/slides/new?source=" + documentId;
  const key = id();
  const page = open(path, key);
  const checkbox = () => screen.findByRole("checkbox", { name: /Use the available material/ });
  fireEvent.click(await checkbox());
  click("Draft outline");
  await screen.findByText("Edit outline");
  page.unmount();
  open(path, key);
  expect(await screen.findByRole("button", { name: "Create slides" })).toBeDisabled();
  fireEvent.click(await checkbox());
  expect(button("Create slides")).toBeEnabled();
});

it("keeps code and citations across undo, redo, a rewrite and a warned layout change", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Code" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  const text = "\tif (x < 2) {\n\n  visit();\n}\n";
  fill("Code", text);
  fireEvent.keyDown(screen.getByLabelText("Code"), { key: "Escape" });
  expect(button("Visual")).toBeEnabled();
  click("Undo");
  click("Undo");
  expect(button("Add visual")).toBeEnabled();
  click("Redo");
  click("Redo");
  fireEvent.click(screen.getByRole("button", { name: "Edit code" }));
  expect(screen.getByLabelText("Code")).toHaveValue(text);
  fireEvent.keyDown(screen.getByLabelText("Code"), { key: "Escape" });
  click("Layout");
  fireEvent.click(screen.getByRole("menuitem", { name: "Section" }));
  expect(screen.getByText(/This removes the slide body, and the visual/)).toBeInTheDocument();
  click("Cancel");
  // Layouts with room for a visual keep it, so they need no warning.
  click("Layout");
  fireEvent.click(screen.getByRole("menuitem", { name: "Callout" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Callout statement" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit code" })).toBeInTheDocument();
  click("Undo");
  fireEvent.keyDown(button("Move Slide title"), { key: "ArrowRight" });
  click("Refine");
  click("Add an example");
  await screen.findByText("A shorter path");
  click("Keep");
  await waitFor(() => expect(saved.length).toBeGreaterThan(0));
  expect(saved.at(-1)!.sections[0]!.slides[0]).toMatchObject({
    title: "A shorter path",
    boxes: { title: { x: 64 } },
    sourceReferences,
    visual: { kind: "code", block: { type: "codeBlock", text } },
  });
});
it("edits a table, replaces it with a hierarchy and removes the visual", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Table" }));
  fill("Header 1", "City");
  fill("Header 2", "Region");
  fill("Row 1, column 1", "A");
  click("Add column");
  expect(screen.getByLabelText("Header 3")).toBeInTheDocument();
  click("Remove column 3");
  expect(screen.queryByLabelText("Header 3")).toBeNull();
  expect(screen.getByLabelText("Row 1, column 1")).toHaveValue("A");
  click("Visual");
  fireEvent.click(screen.getByRole("menuitem", { name: "Diagram" }));
  fill("Structure", "hierarchy");
  expect(screen.getByLabelText("Structure")).toHaveValue("hierarchy");
  click("Remove visual");
  expect(button("Add visual")).toBeEnabled();
});
it("explains unsupported formulae on the slide and accepts a fraction", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Maths" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fill("LaTeX", "\\hat{x}");
  expect(screen.getByRole("alert")).toHaveTextContent("accents");
  fill("LaTeX", "\\frac{x}{y}");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText("LaTeX")).toHaveValue("\\frac{x}{y}");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]).toMatchObject({
    visual: { kind: "maths", block: { type: "blockMath", latex: "\\frac{x}{y}" } },
  });
});

it("keeps an invalid formula and its warning while notes are edited, saved and undone", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Maths" }));
  fill("LaTeX", "\\hat{x}");
  const kept = () => {
    expect(screen.getByLabelText("LaTeX")).toHaveValue("\\hat{x}");
    expect(screen.getByRole("alert")).toHaveTextContent(/accents.*This edit isn’t saved/);
  };
  fill("Speaker notes", "Explain the hat");
  kept();
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  await waitFor(() => expect(button("Save")).toBeDisabled());
  kept();
  expect(saved[0]!.sections[0]!.slides[0]).toMatchObject({
    speakerNotes: "Explain the hat",
    visual: { block: { latex: "x = y" } },
  });
  click("Undo");
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("Ask for examples");
  kept();
  click("Revert");
  expect(screen.getByLabelText("LaTeX")).toHaveValue("x = y");
});

it("goes to the current visual when its type is chosen again, and Undo restores a replaced one", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Table" }));
  fill("Header 1", "City");
  fill("Row 1, column 1", "Ipoh");
  act(() => screen.getByLabelText("Speaker notes").focus());
  expect(screen.queryByRole("button", { name: "Add row" })).toBeNull();

  click("Visual");
  fireEvent.click(screen.getByRole("menuitem", { name: "Table" }));
  expect(screen.getByLabelText("Header 1")).toHaveValue("City");
  expect(screen.getByLabelText("Header 1")).toHaveFocus();
  expect(screen.getByLabelText("Row 1, column 1")).toHaveValue("Ipoh");
  expect(button("Add row")).toBeVisible();

  click("Visual");
  fireEvent.click(screen.getByRole("menuitem", { name: "Diagram" }));
  expect(screen.queryByLabelText("Header 1")).toBeNull();
  click("Undo");
  expect(screen.getByLabelText("Header 1")).toHaveValue("City");
  expect(screen.getByLabelText("Row 1, column 1")).toHaveValue("Ipoh");
});

it("names the slide and disables download when saved maths fails preflight", async () => {
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith("slides/" + deckId))
      return documentResponse({
        ...deck,
        sections: [
          {
            ...deck.sections[0],
            slides: [
              {
                ...slide,
                visual: { kind: "maths", block: { type: "blockMath", latex: "\\hat{x}" } },
              },
            ],
          },
        ],
      });
    return original(url, init);
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Export" }));
  const dialog = await screen.findByRole("dialog", { name: "Export" });
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/Finding a path.*accents/);
  expect(button("Download")).toBeDisabled();
  expect(calls("export.pptx")).toHaveLength(0);
});

function longOutline(...lengths: number[]): SlideOutline {
  let n = 0;
  return {
    ...outline,
    sections: lengths.map((length, s) => ({
      id: id(),
      title: "Section " + (s + 1),
      sourceReferences,
      slides: Array.from({ length }, () => ({
        id: id(),
        title: "Point " + (n += 1),
        summary: "One takeaway",
        layout: "titleAndContent",
        sourceReferences,
      })),
    })),
  };
}
const written = () =>
  calls("generate-deck").map(([, init]) =>
    SlideOutlineSchema.parse(JSON.parse(String(init?.body)).outline).sections.flatMap((section) =>
      section.slides.map((row) => Number(row.title.replace("Point ", ""))),
    ),
  );
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const titles = (value?: SlideDeck) =>
  value?.sections.flatMap((section) => section.slides.map((row) => row.title));

/** Drafts the given outline and holds every request for slides until it is answered. */
async function draftLong(plan: SlideOutline, key = id()) {
  const fallback = fetcher.getMockImplementation()!;
  const held: { signal?: AbortSignal | null; answer: (ok?: boolean) => Promise<void> }[] = [];
  fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith("generate-outline")) return Response.json(plan);
    if (!String(url).endsWith("generate-deck")) return fallback(url, init);
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      held.push({
        signal: init?.signal,
        answer: (ok = true) =>
          act(async () => {
            resolve(ok ? await fallback(url, init) : error("The AI server is busy."));
          }),
      });
    });
  });
  const path = "/slides/new?source=" + documentId;
  const page = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  click("Draft outline");
  await screen.findByText("Edit outline");
  return { held, page, reopen: () => open(path, key) };
}
const progress = () => within(screen.getByRole("dialog", { name: "Creating slides" }));

it("shows Automatic and Exact together, supports presets and exact counts, and sends the right payload", async () => {
  const key = id();
  const path = "/slides/new?source=" + documentId;
  const page = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });

  const group = () => screen.getByRole("radiogroup", { name: "Deck length" });
  const automatic = () => within(group()).getByRole("radio", { name: "Automatic" });
  const exact = () => within(group()).getByRole("radio", { name: "Exact" });

  expect(automatic()).toBeVisible();
  expect(exact()).toBeVisible();
  expect(automatic()).toHaveAttribute("aria-checked", "true");
  expect(exact()).toHaveAttribute("aria-checked", "false");
  expect(screen.queryByRole("spinbutton", { name: "Exact slide count" })).toBeNull();
  expect(screen.queryByText(/8 slides/)).toBeNull();

  click("Draft outline");
  expect(await screen.findByText("Edit outline")).toBeVisible();
  expect(request("generate-outline")).not.toHaveProperty("targetSlideCount");

  click("Back to deck settings");
  fireEvent.click(exact());
  expect(automatic()).toHaveAttribute("aria-checked", "false");
  expect(exact()).toHaveAttribute("aria-checked", "true");

  // Reach 60 slides in a single click via lecture preset and verify preview + CTA update.
  fireEvent.click(screen.getByRole("button", { name: /60 slides.*Workshop/ }));
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(60);
  expect(screen.getByText("60 slides")).toBeVisible();
  expect(button("Draft 60 slides")).toBeEnabled();

  fireEvent.change(screen.getByRole("spinbutton", { name: "Exact slide count" }), {
    target: { value: "100" },
  });

  fetcher.mockClear();
  click("Draft 100 slides");
  await screen.findByText("Edit outline");
  expect(request("generate-outline").targetSlideCount).toBe(100);
  page.unmount();
  open(path, key);
  expect(await screen.findByText("Edit outline")).toBeVisible();
});

it("sends a slide limit instead of an exact count and restores it with the draft", async () => {
  const key = id();
  const path = "/slides/new?source=" + documentId;
  const page = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  fireEvent.click(screen.getByRole("radio", { name: "At most" }));
  fireEvent.click(screen.getByRole("button", { name: /15 slides/ }));
  // A limit is not a count, so the preview does not promise 15 slides.
  expect(screen.queryByText("15 slides")).toBeNull();
  page.unmount();

  open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  expect(screen.getByRole("radio", { name: "At most" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("spinbutton", { name: "Maximum slide count" })).toHaveValue(15);
  click("Draft up to 15 slides");
  await screen.findByText("Edit outline");
  expect(request("generate-outline")).toMatchObject({ maxSlideCount: 15 });
  expect(request("generate-outline")).not.toHaveProperty("targetSlideCount");

  // Changing from a limit to an exact count needs a new outline and sends only that.
  click("Back to deck settings");
  fetcher.mockClear();
  fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
  click("Draft 15 slides");
  await screen.findByText("Edit outline");
  expect(request("generate-outline")).toMatchObject({ targetSlideCount: 15 });
  expect(request("generate-outline")).not.toHaveProperty("maxSlideCount");
});

it("restores saved exact lengths for both current and legacy drafts", async () => {
  const key = id();
  const path = "/slides/new?source=" + documentId;
  const page = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
  fireEvent.click(screen.getByRole("button", { name: /25 slides.*1-hour lecture/ }));
  expect(button("Draft 25 slides")).toBeEnabled();
  page.unmount();

  // Current draft restores automaticLength=false and requestedCount=25.
  const restored = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  expect(screen.getByRole("radio", { name: "Exact" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(25);
  expect(button("Draft 25 slides")).toBeEnabled();
  restored.unmount();

  // Legacy draft without automaticLength still restores Exact with saved count.
  for (const name of Object.keys(sessionStorage))
    if (/:automaticLength$/.test(name)) sessionStorage.removeItem(name);
  open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  expect(screen.getByRole("radio", { name: "Exact" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(25);
  expect(button("Draft 25 slides")).toBeEnabled();
});

it("enforces the 12-slide limit for funded Gemini while preserving saved drafts above 12", async () => {
  const key = id();
  const path = "/slides/new?source=" + documentId;
  const fallback = fetcher.getMockImplementation()!;
  let optionResponse: boolean | "free-tier" | "openai-compatible" = "openai-compatible";
  fetcher.mockImplementation(async (url, init) =>
    String(url).endsWith("slides/generation/options")
      ? Response.json(optionResponse)
      : fallback(url, init),
  );

  // Save a 40-slide draft under a non-funded provider.
  const initial = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
  fireEvent.click(screen.getByRole("button", { name: /40 slides.*2-hour lecture/ }));
  expect(button("Draft 40 slides")).toBeEnabled();
  initial.unmount();

  // Reopen the same draft under funded Gemini (options endpoint returns true).
  optionResponse = true;
  const fundedView = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  const consentBox = await screen.findByRole("checkbox", {
    name: /uses the configured budget/i,
  });
  fireEvent.click(consentBox);

  // Saved 40 is preserved, presets above 12 are hidden, and drafting is blocked.
  const input = screen.getByRole("spinbutton", { name: "Exact slide count" });
  expect(input).toHaveValue(40);
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(
    screen.getByText(
      "Saved count is 40 slides, above the 12-slide limit. Lower it to 12 or fewer, or switch to Automatic.",
    ),
  ).toBeVisible();
  expect(
    screen.getByText(
      "Funded generation supports up to 12 slides. Lower the slide count or switch to Automatic.",
    ),
  ).toBeVisible();
  expect(button("Draft 40 slides")).toBeDisabled();
  for (const count of [15, 25, 40, 60]) {
    expect(screen.queryByRole("button", { name: new RegExp(`^${count} slides`) })).toBeNull();
  }
  for (const count of [6, 8, 10, 12]) {
    expect(screen.getByRole("button", { name: new RegExp(`^${count} slides`) })).toBeVisible();
  }

  // Switching to Automatic unblocks drafting while keeping saved 40 intact.
  fireEvent.click(screen.getByRole("radio", { name: "Automatic" }));
  expect(button("Draft outline")).toBeEnabled();
  fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(40);
  expect(button("Draft 40 slides")).toBeDisabled();
  fundedView.unmount();

  // Reopening under non-funded provider proves saved 40 was never mutated.
  optionResponse = "openai-compatible";
  const nonFundedView = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(40);
  expect(button("Draft 40 slides")).toBeEnabled();
  nonFundedView.unmount();

  // Back in funded mode, picking the 12-slide preset resolves the limit and shows funded copy.
  optionResponse = true;
  open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  fireEvent.click(await screen.findByRole("checkbox", { name: /uses the configured budget/i }));
  fireEvent.click(screen.getByRole("button", { name: /^12 slides/ }));
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(12);
  expect(
    screen.getByText("Sets an exact number of slides. Funded generation supports up to 12 slides."),
  ).toBeVisible();
  expect(button("Draft 12 slides")).toBeEnabled();
});

it.each([
  ["mock", false],
  ["free-tier", "free-tier"],
] as const)(
  "keeps the full 1–100 range and lecture presets for %s mode",
  async (_label, optionResponse) => {
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith("slides/generation/options")
        ? Response.json(optionResponse)
        : fallback(url, init),
    );
    open("/slides/new?source=" + documentId);
    await screen.findByRole("button", { name: "Remove Networks.pdf" });
    await waitFor(() => expect(calls("slides/generation/options")).toHaveLength(1));

    fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
    expect(screen.getByText("Sets an exact number of slides. Maximum 100 slides.")).toBeVisible();
    for (const count of [10, 15, 25, 40, 60]) {
      expect(screen.getByRole("button", { name: new RegExp(`^${count} slides`) })).toBeVisible();
    }
    expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveAttribute(
      "max",
      "100",
    );
  },
);

it("opens a draft that was planned with a number before the automatic length existed", async () => {
  const key = id();
  const path = "/slides/new?source=" + documentId;
  const page = open(path, key);
  await screen.findByRole("button", { name: "Remove Networks.pdf" });
  fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
  click("Draft 8 slides");
  await screen.findByText("Edit outline");
  page.unmount();
  for (const name of Object.keys(sessionStorage))
    if (/:(automaticLength|writtenSlides)$/.test(name)) sessionStorage.removeItem(name);
  open(path, key);
  expect(await screen.findByText("Edit outline")).toBeVisible();
  await waitFor(() => expect(button("Create slides")).toBeEnabled());
});

it("adds outline slides up to 100 and suggests splitting larger sources", async () => {
  await draftLong({ ...longOutline(50, 49), neededSlideCount: 155 });
  expect(screen.getByRole("note")).toHaveTextContent(/about 155 slides.*more than one deck/);
  const add = () => screen.getAllByRole("button", { name: /^Add (slide|section)$/ });
  fireEvent.click(add()[0]!);
  expect(screen.getByRole("heading", { name: "100 slides" })).toBeVisible();
  for (const control of add()) expect(control).toBeDisabled();
  click("Remove slide 100");
  for (const control of add()) expect(control).toBeEnabled();
});

it("writes a long deck in batches by section, two at a time and in order", async () => {
  const { held } = await draftLong(longOutline(5, 6, 20, 4));
  click("Create slides");
  await waitFor(() => expect(held).toHaveLength(2));
  expect(progress().getByRole("status")).toHaveTextContent("Writing slides 1–21 of 35");
  expect(written()).toEqual([range(1, 11), range(12, 21)]);
  const first = request("generate-deck");
  expect(first.otherSlides).toEqual(range(12, 35).map((n) => "Point " + n));
  expect(first.sourceReferences).toEqual([{ documentId }]);
  // The second batch finishes first.
  await held[1]!.answer();
  await waitFor(() => expect(held).toHaveLength(3));
  expect(progress().getByRole("status")).toHaveTextContent("Writing slides 1–11 and 22–31 of 35");
  await held[2]!.answer();
  await waitFor(() => expect(held).toHaveLength(4));
  await held[3]!.answer();
  expect(progress().getByRole("status")).toHaveTextContent("Writing slides 1–11 of 35");
  await held[0]!.answer();
  await screen.findByLabelText("Speaker notes");
  expect(written()).toEqual([range(1, 11), range(12, 21), range(22, 31), range(32, 35)]);
  expect(saved).toHaveLength(1);
  expect(titles(saved[0])).toEqual(range(1, 35).map((n) => "Point " + n));
  expect(saved[0]!.sections.map((section) => section.slides.length)).toEqual([5, 6, 20, 4]);
});

it("keeps finished batches after a failure and only requests the missing ones", async () => {
  const { held } = await draftLong(longOutline(10, 10, 10));
  click("Create slides");
  await waitFor(() => expect(held).toHaveLength(2));
  await held[0]!.answer(false);
  expect(screen.queryByRole("alert")).toBeNull();
  await held[1]!.answer();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Slides 1–10 were not written. The AI server is busy. Finished slides are kept.",
  );
  expect(held).toHaveLength(2);
  click("Retry");
  await waitFor(() => expect(held).toHaveLength(4));
  await held[2]!.answer();
  await held[3]!.answer();
  await screen.findByLabelText("Speaker notes");
  expect(written()).toEqual([range(1, 10), range(11, 20), range(1, 10), range(21, 30)]);
  expect(titles(saved[0])).toEqual(range(1, 30).map((n) => "Point " + n));
});

it("keeps completed slides across a renamed deck, removal, insertion and reorder", async () => {
  const plan = longOutline(25);
  plan.title = "Networks (2)";
  let finished = restoreParts("");
  const requested: string[] = [];
  const run = () =>
    writeDeck({
      outline: plan,
      theme: deck.theme,
      finished,
      signal: new AbortController().signal,
      onWriting: () => {},
      onFinished: () => {},
      write: async (part) => {
        if (part.from > 16 && plan.title === "Networks (2)") throw new Error("Busy");
        requested.push(...part.outline.sections.flatMap((s) => s.slides.map((r) => r.title)));
        return writeSlides({ outline: part.outline, theme: deck.theme });
      },
    });
  await expect(run()).rejects.toThrow(/Busy/);
  finished = restoreParts(JSON.stringify([...finished]));
  requested.length = 0;
  plan.title = "Networks (3)";
  const rows = plan.sections[0]!.slides;
  rows.splice(0, 1);
  rows.splice(2, 0, { ...rows[0]!, id: id(), title: "New topic" });
  rows.push(rows.shift()!);
  const result = await run();
  expect(requested).toEqual(["New topic", ...range(17, 25).map((n) => "Point " + n)]);
  expect(result.title).toBe(plan.title);
  expect(titles(result)).toEqual(rows.map((r) => r.title));
});

it("stops on cancel and reuses every unchanged slide after a reload", async () => {
  const { held, page, reopen } = await draftLong(longOutline(10, 10, 10));
  click("Create slides");
  await waitFor(() => expect(held).toHaveLength(2));
  await held[0]!.answer();
  await waitFor(() => expect(held).toHaveLength(3));
  await held[1]!.answer();
  click("Cancel");
  expect(held[2]!.signal?.aborted).toBe(true);
  expect(held).toHaveLength(3);
  expect(saved).toHaveLength(0);

  page.unmount();
  reopen();
  await waitFor(() => expect(button("Create slides")).toBeEnabled());
  fill("Summary 12", "A different takeaway");
  click("Create slides");
  await waitFor(() => expect(held).toHaveLength(5));
  await held[3]!.answer();
  await held[4]!.answer();
  await screen.findByLabelText("Speaker notes");
  expect(written().slice(3)).toEqual([[12], range(21, 30)]);
  expect(titles(saved[0])).toEqual(range(1, 30).map((n) => "Point " + n));
});

it.each([
  [100, true],
  [130, true],
  [99, false],
])("opens a saved deck of %i slides and limits adding more", async (length, full) => {
  const fallback = fetcher.getMockImplementation()!;
  const long = writeSlides({ outline: longOutline(length), theme: deck.theme });
  fetcher.mockImplementation(async (url, init) =>
    String(url).endsWith("slides/" + deckId) && !init?.method?.match(/PUT/)
      ? documentResponse(long)
      : fallback(url, init),
  );
  open();
  await screen.findByLabelText("Speaker notes");
  expect(screen.getByText("1 / " + length)).toBeVisible();
  const duplicate = screen.getByRole<HTMLButtonElement>("button", { name: "Duplicate slide" });
  expect(duplicate.disabled).toBe(full);
  click("Add slide");
  const item = await screen.findByRole<HTMLButtonElement>("menuitem", { name: "Content" });
  expect(item.disabled).toBe(full);
  expect(!!screen.queryByText("A deck can have up to 100 slides.")).toBe(full);
});

it("changes and removes visual suggestions and identifies slides that kept only the text", async () => {
  const plan = longOutline(2);
  plan.sections[0]!.slides[0]!.visualSuggestion = {
    kind: "table",
    description: "Compare the routes",
  };
  const { held } = await draftLong(plan);
  expect(screen.getByLabelText("Visual description 1")).toHaveValue("Compare the routes");
  fill("Visual 1", "");
  expect(screen.queryByLabelText("Visual description 1")).toBeNull();
  fill("Visual 2", "diagram");
  fill("Visual description 2", "Trace a path");
  click("Create slides");
  await waitFor(() => expect(held).toHaveLength(1));
  const [first, second] = request("generate-deck").outline.sections[0].slides;
  expect(first.title).toBe("Point 1");
  expect(first).not.toHaveProperty("visualSuggestion");
  expect(second.visualSuggestion).toEqual({ kind: "diagram", description: "Trace a path" });
  await held[0]!.answer();
  expect(await screen.findByText(/The planned visual on slide 2 was left out/)).toBeVisible();
});

it.each([
  ["5, 8, 11", "slides 5, 8 and 11"],
  [Array.from({ length: 34 }, (_, i) => i + 1).join(", "), "34 slides"],
])("summarizes omitted visuals on %s", async (missingVisuals, which) => {
  open("/slides/" + deckId, id(), { missingVisuals });
  const notice = await screen.findByText(
    `Planned visuals on ${which} were left out because they didn't pass our checks. The slide text is unchanged.`,
  );
  expect(notice.closest('[role="status"]')).toBeVisible();
  if (which === "34 slides") {
    expect(screen.queryByText("Slides " + missingVisuals)).toBeNull();
    click("Show slides");
    expect(await screen.findByText("Slides " + missingVisuals)).toBeVisible();
  } else expect(screen.queryByRole("button", { name: "Show slides" })).toBeNull();
});

it.each(["0", "2, ", "1, 1", "2, 3.5", "101", "5, text", 5])(
  "ignores malformed slide numbers %s",
  async (missingVisuals) => {
    open("/slides/" + deckId, id(), { missingVisuals });
    await screen.findByLabelText("Speaker notes");
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  },
);

it("keeps a dismissed visual notice dismissed after a reload and shows a new one", async () => {
  let location: Partial<Location<Record<string, unknown>>> = {
    pathname: "/slides/" + deckId,
    state: { fromStudio: true, missingVisuals: "3, 17" },
  };
  function Entry() {
    location = useLocation();
    return null;
  }
  const load = () =>
    render(
      <MemoryRouter initialEntries={[location]}>
        <Entry />
        <Routes>
          <Route path="/slides/:id" element={<SlidesEditor />} />
        </Routes>
      </MemoryRouter>,
    );
  const page = load();
  expect(await screen.findByText(/Planned visuals on slides 3 and 17 were left out/)).toBeVisible();
  click("Dismiss");
  expect(screen.queryByText(/were left out/)).toBeNull();
  page.unmount();

  const reloaded = load();
  await screen.findByLabelText("Speaker notes");
  expect(screen.queryByText(/were left out/)).toBeNull();
  expect(location.state).toMatchObject({ fromStudio: true });
  reloaded.unmount();

  location = { ...location, state: { missingVisuals: "5" } };
  load();
  expect(
    await screen.findByText(
      "The planned visual on slide 5 was left out because it didn't pass our checks. The slide text is unchanged.",
    ),
  ).toBeVisible();
});

it("invalidates only the changed visual in the finished slides cache", async () => {
  const outline = longOutline(3);
  const finished = restoreParts("");
  const requests: string[][] = [];
  const run = () =>
    writeDeck({
      outline,
      theme: deck.theme,
      finished,
      signal: new AbortController().signal,
      onWriting: () => {},
      onFinished: () => {},
      write: async (part) => {
        requests.push(part.outline.sections.flatMap((s) => s.slides.map((r) => r.title)));
        return writeSlides({ outline: part.outline, theme: deck.theme });
      },
    });
  await run();
  const row = outline.sections[0]!.slides[1]!;
  row.visualSuggestion = { kind: "code", description: "Show the loop" };
  await run();
  delete row.visualSuggestion;
  await run();
  expect(requests).toEqual([["Point 1", "Point 2", "Point 3"], ["Point 2"], ["Point 2"]]);
});

it("undoes, redoes, duplicates and resets box changes and warns before changing layout", async () => {
  open();
  await screen.findByLabelText("Speaker notes");
  const reset = () => screen.getByRole("menuitem", { name: "Reset layout" });
  click("Layout");
  expect(reset()).toBeDisabled();
  fireEvent.keyDown(reset(), { key: "Escape" });
  const frame = button("Move Slide body");
  act(() => frame.focus());
  fireEvent.keyDown(frame, { key: "ArrowRight" });
  fireEvent.keyDown(frame, { key: "ArrowUp", shiftKey: true });
  const moved = frame.parentElement!.style.cssText;
  click("Undo");
  expect(frame.parentElement!.style.cssText).not.toBe(moved);
  click("Redo");
  expect(frame.parentElement!.style.cssText).toBe(moved);
  click("Theme");
  fireEvent.click(screen.getByText("Deep Navy"));
  expect(button("Move Slide body").parentElement!.style.cssText).toBe(moved);
  click("Duplicate slide");
  expect(button("Move Slide body").parentElement!.style.cssText).toBe(moved);
  click("Layout");
  fireEvent.click(screen.getByRole("menuitem", { name: "Two columns" }));
  expect(screen.getByText(/resets the positions/)).toBeVisible();
  click("Change layout");
  click("Layout");
  expect(reset()).toBeDisabled();
  fireEvent.keyDown(reset(), { key: "Escape" });
  click("Undo");
  expect(button("Move Slide body").parentElement!.style.cssText).toBe(moved);
  click("Layout");
  fireEvent.click(reset());
  expect(button("Move Slide body").parentElement!.style.cssText).not.toBe(moved);
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]!.boxes?.body?.x).toBe(64);
  expect(saved[0]!.sections[0]!.slides[1]!.boxes).toBeUndefined();
});

it("preserves a text citation across figure edits and releases a figure-only reference", () => {
  const slide = {
    id: slideId,
    layout: "titleAndContent" as const,
    title: "Routes",
    body: "Path",
    sourceReferences,
  };
  const figure = {
    kind: "figure" as const,
    citation: { documentId, segmentId },
    assetId: id(),
    altText: "Map",
  };
  expect(withVisual(withVisual(slide, figure)).sourceReferences).toEqual(sourceReferences);
  const added = withVisual(slide, { ...figure, citation: { documentId: id(), segmentId: id() } });
  expect(withVisual(JSON.parse(JSON.stringify(added))).sourceReferences).toEqual(sourceReferences);
});

it("removes stale section and deck references after a visual change", async () => {
  const stale = { documentId: id(), segmentId: id() };
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (String(url).endsWith("/" + deckId) && init?.method !== "PUT")
      return documentResponse({
        ...deck,
        sourceReferences: [...sourceReferences, stale],
        sections: [{ ...deck.sections[0], sourceReferences: [...sourceReferences, stale] }],
      });
    return fallback(url, init);
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Add visual" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Code" }));
  fill("Code", "draw()");
  click("Save");
  await waitFor(() => expect(saved.length).toBeGreaterThan(0));
  expect(saved.at(-1)!.sourceReferences).toEqual(sourceReferences);
  expect(saved.at(-1)!.sections[0]!.sourceReferences).toEqual(sourceReferences);
});

it("undoes a held arrow in one step without losing earlier changes", async () => {
  open();
  await screen.findByLabelText("Speaker notes");
  fill("Speaker notes", "A reminder");
  const frame = button("Move Slide body");
  const before = frame.parentElement!.style.cssText;
  for (let i = 0; i < 10; i++) fireEvent.keyDown(frame, { key: "ArrowRight", repeat: i > 0 });
  expect(frame.parentElement!.style.cssText).not.toBe(before);
  click("Undo");
  expect(frame.parentElement!.style.cssText).toBe(before);
  expect(screen.getByLabelText("Speaker notes")).toHaveValue("A reminder");
});
function openTable(x: number, y: number) {
  const original = fetcher.getMockImplementation()!;
  const table = {
    ...slide,
    sourceReferences: [],
    visual: {
      kind: "table",
      header: ["Treatment", "Days"],
      rows: [
        ["Wet", "7"],
        ["Dry", "21"],
      ],
    },
    boxes: {
      title: { x: 24, y: 40, width: 600, height: 70 },
      visual: { x, y, width: 141, height: 72 },
    },
  };
  fetcher.mockImplementation(async (url, init) =>
    String(url).endsWith("slides/" + deckId) && !init?.method?.includes("PUT")
      ? documentResponse({
          ...deck,
          theme: "academic-clean",
          sections: [{ ...deck.sections[0], slides: [table] }],
        })
      : original(url, init),
  );
  open();
}
it("saves text typed after Enter and Backspace in the empty body of a visual-led slide", async () => {
  const original = fetcher.getMockImplementation()!;
  const visual = {
    kind: "chart",
    chartType: "bar",
    categories: ["Tin", "Zinc"],
    series: [{ name: "Lanterns", values: [4, 7] }],
  };
  fetcher.mockImplementation(async (url, init) =>
    String(url).endsWith("slides/" + deckId) && init?.method !== "PUT"
      ? documentResponse({
          ...deck,
          sections: [{ ...deck.sections[0], slides: [{ ...slide, body: { blocks: [] }, visual }] }],
        })
      : original(url, init),
  );
  open();
  const field = await screen.findByRole("textbox", { name: "Slide body" });
  act(() => field.focus());
  fireEvent.keyDown(field, { key: "Enter" });
  fireEvent.keyDown(field, { key: "Backspace" });
  fireEvent(
    field,
    new InputEvent("beforeinput", {
      inputType: "insertText",
      data: "Text",
      cancelable: true,
      bubbles: true,
    }),
  );
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]).toMatchObject({ body: body("Text"), visual });
});
it("grows a table for a new font and undoes the theme and rectangle together", async () => {
  openTable(360, 170);
  await screen.findByLabelText("Speaker notes");
  const frame = () => button("Move Visual").parentElement!.style.cssText;
  const original = frame();
  click("Theme");
  expect(screen.queryAllByText(/Shorten the table/)).toHaveLength(0);
  fireEvent.click(screen.getByText("Deep Navy"));
  expect(frame()).not.toBe(original);
  click("Undo");
  expect(frame()).toBe(original);
  click("Redo");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]!.boxes?.visual).toMatchObject({
    x: 360,
    y: 170,
    height: 72,
    width: 143,
  });
});
it("removes only the visual override when an edited table cannot grow in place", async () => {
  openTable(819, 422);
  const cell = await screen.findByLabelText("Row 1, column 1");
  act(() => cell.focus());
  click("Add row");
  fill("Row 3, column 1", "Rain");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]!.sections[0]!.slides[0]!.boxes).toEqual({
    title: { x: 24, y: 40, width: 600, height: 70 },
  });
});

it("undoes table growth and the section and deck reference refresh together", async () => {
  // The only slide no longer cites the source still listed on the section and deck.
  openTable(360, 170);
  const cell = await screen.findByLabelText("Row 1, column 1");
  act(() => cell.focus());
  click("Add row");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(1));
  const check = (d: SlideDeck, height: number, refs: SlideDeck["sourceReferences"]) => {
    expect(d.sourceReferences).toEqual(refs);
    expect(d.sections[0]!.sourceReferences).toEqual(refs);
    const s = d.sections[0]!.slides[0]!;
    expect(s.boxes?.visual).toEqual({ x: 360, y: 170, width: 141, height });
    expect(
      s.layout === "titleAndContent" && s.visual?.kind === "table" && s.visual.rows,
    ).toHaveLength(height === 96 ? 3 : 2);
  };
  check(saved[0]!, 96, []);
  click("Undo");
  click("Save");
  await waitFor(() => expect(saved).toHaveLength(2));
  check(saved[1]!, 72, sourceReferences);
});

it.each(["duplicate", "move", "delete", "delete section", "undo removal", "restore from toast"])(
  "updates slide citations in the same history step on %s",
  async (action) => {
    const b = [{ documentId: id(), segmentId: id() }],
      c = [{ documentId: id(), segmentId: id() }];
    const second = {
      ...slide,
      id: id(),
      outlineSlideId: undefined,
      title: "Second",
      sourceReferences: b,
    };
    const third = {
      ...slide,
      id: id(),
      outlineSlideId: undefined,
      title: "Third",
      sourceReferences: c,
    };
    const firstSection = deck.sections[0]!;
    const stale = action === "duplicate";
    const start = {
      ...deck,
      sourceReferences: stale ? b : [...sourceReferences, ...b, ...c],
      sections: [
        {
          ...firstSection,
          slides: [slide, second],
          sourceReferences: stale ? b : [...sourceReferences, ...b],
        },
        { id: id(), title: "Next", slides: [third], sourceReferences: c },
      ],
    };
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) =>
      String(url).endsWith("/" + deckId) && init?.method !== "PUT"
        ? documentResponse(start)
        : fallback(url, init),
    );
    open();
    if (action === "restore from toast") render(<Toaster />);
    await screen.findByLabelText("Speaker notes");
    if (action === "duplicate") click("Duplicate slide");
    else if (action === "move") {
      click("Slide 2, Second");
      fireEvent.keyDown(window, { altKey: true, key: "ArrowDown" });
    } else {
      if (action === "delete section") click("Slide 3, Third");
      click("Delete slide");
      if (action === "restore from toast") {
        fill("Speaker notes", "Later edit");
        fireEvent.click(
          within(screen.getByText("Slide removed").parentElement!).getByRole("button", {
            name: "Undo",
          }),
        );
      }
      if (action === "undo removal") {
        fireEvent.click(screen.getByTitle("Undo"));
        fill("Speaker notes", "Restored");
      }
    }
    click("Save");
    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    const result = saved.at(-1)!;
    const expected =
      action === "move"
        ? [sourceReferences, [...c, ...b]]
        : action === "delete"
          ? [b, c]
          : action === "delete section"
            ? [[...sourceReferences, ...b]]
            : [[...sourceReferences, ...b], c];
    expect.soft(result.sections.map((s) => s.sourceReferences)).toEqual(expected);
    expect(result.sourceReferences).toEqual(expected.flat());
  },
);
