import { MemoryRouter, Routes, Route } from "react-router";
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
import {
  SlideDeckSchema,
  SlideOutlineSchema,
  type SlideDeck,
  type SlideContent,
} from "@paperforge/shared";
import { getWorkspace, reload, setWorkspaceUser, useLibrary } from "../../lib/workspace";
import { Toaster } from "../../components/studio";
import { UploadProvider } from "../../components/studio/Upload";
import { mockUploads } from "../../tests/background-uploads";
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
        return Response.json(value);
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
          return Response.json(deck);
        case "slides/generation/options":
          return Response.json(enabled ? "openai-compatible" : false);
        case "slides/generate-outline":
          return Response.json(outline);
        case "slides/generate-deck":
          return Response.json(
            "selected" in JSON.parse(String(init?.body))
              ? [{ ...slide, title: "A shorter path" }]
              : deck,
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
function open(path = "/slides/" + deckId, key = id()) {
  return render(
    <MemoryRouter
      initialEntries={[
        {
          pathname: path.split("?")[0],
          search: path.includes("?") ? "?" + path.split("?")[1] : "",
          key,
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
  await waitFor(() => expect(button("Draft 8 slides")).toBeEnabled());
  click("Draft 8 slides");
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
  await waitFor(() => expect(button("Draft 8 slides")).toBeEnabled());
  click("Draft 8 slides");
  await screen.findByText("Edit outline");
  fill("Title 1", "How to trace a path");

  await uploads.finish(1);
  await screen.findByText("2 documents added.");
  expect(screen.getByLabelText("Title 1")).toHaveValue("How to trace a path");
  expect(button("Create slides")).toBeEnabled();

  click("Back to deck settings");
  await screen.findByRole("button", { name: "Remove Trees.pdf" });
  expect(button("Draft 8 slides")).toBeEnabled();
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
  expect(within(dialog).getByRole("status")).toHaveTextContent("Writing slides");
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
  const withFooter = { ...deck, footer: "CS 201" };
  expect(saved).toEqual([withFooter, withFooter]);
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
  click("Draft 8 slides");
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
  click("Draft 8 slides");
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
  click("Draft 8 slides");
  await screen.findByText("Edit outline");
  expect(request("generate-outline").sourceReferences).toEqual(
    documents.map((doc) => ({ documentId: doc.id })),
  );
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
  expect(screen.queryByRole("button", { name: "Rewrite" })).toBeNull();
  click("Layout");
  fireEvent.click(screen.getByRole("menuitem", { name: "Title" }));
  click("Change layout");
  expect(screen.queryByLabelText("Slide body")).toBeNull();
  click("Undo");
  expect(screen.queryByLabelText("Insert equation")).toBeNull();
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
  click("Rewrite");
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
  await screen.findByRole("button", { name: "Rewrite" });
  click("Rewrite");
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
  await screen.findByRole("button", { name: "Rewrite" });
  click("Duplicate slide");
  click("Slide 1, Finding a path");
  await improve();
  await waitFor(() => expect(requests).toHaveLength(1));
  click("Slide 2, Finding a path");
  click("Slide 1, Finding a path");
  expect(button("Rewrite")).toBeEnabled();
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
  await screen.findByRole("button", { name: "Rewrite" });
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
            updatedAt: changed ? "2026-12-02T00:00:00Z" : "2026-12-01T00:00:00Z",
          },
        ],
      });
    if (changed && url === "/api/v1/slides/" + deckId && init?.method !== "PUT")
      return Response.json(newerDeck);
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
  fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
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
  fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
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
  fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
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
    String(url).endsWith("/slides/" + deckId) ? Response.json(long) : fallback(url, init),
  );
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
  click("Shorten");
  fireEvent.click(await screen.findByRole("radio", { name: "Original" }));
  const page = screen.getByRole("article", { name: "Finding a path" });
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
  fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByRole("button", { name: "Shorten" });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  click("Add slide");
  fireEvent.click(screen.getByRole("menuitem", { name: "Title" }));
  click("Rewrite");
  expect(await screen.findByText(/no usable linked text/)).toBeVisible();
});

it("does not offer to rewrite a slide linked only to ineligible material", async () => {
  generationEligible = false;
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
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
    if (url === "/api/v1/slides/" + deckId) return Response.json({ ...deck, title: "New deck" });
    const response = await fallback(url, init);
    if (url !== "/api/v1/slides") return response;
    const { decks } = await response.json();
    return Response.json({ decks: [{ ...decks[0], updatedAt: "2026-12-23T00:00:00Z" }] });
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
  click("Draft 8 slides");
  await screen.findByText("Edit outline");
  page.unmount();
  open(path, key);
  expect(await screen.findByRole("button", { name: "Create slides" })).toBeDisabled();
  fireEvent.click(await checkbox());
  expect(button("Create slides")).toBeEnabled();
});
