import { SlideDeckSchema, type SlideDeck } from "@paperforge/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { sampleDeck } from "./sample-deck";
import { SlidesPage } from "./SlidesPage";
import { selectedSlides, applyRevisions } from "./CustomizeSlides";

afterEach(() => vi.unstubAllGlobals());

it.each([
  { mode: "free-tier", disclosure: /external AI service/ },
  { mode: "openai-compatible", disclosure: /your configured AI server/ },
])(
  "opens the complete source by default, saves once, and sends only a selected range for revision in $mode mode",
  async ({ mode, disclosure }) => {
    const source = {
      id: crypto.randomUUID(),
      fileName: "Graphs.pdf",
      format: "pdf",
      status: "partial",
      warnings: [
        { code: "OMITTED_VISUAL_CONTENT", message: "One diagram skipped." },
        { code: "OMITTED_VISUAL_CONTENT", message: "Another diagram skipped." },
      ],
      segments: [1, 2, 3, 4].map((pageNumber) => ({
        id: crypto.randomUUID(),
        text: "Lesson " + pageNumber,
        locator: { kind: "pdf-page", pageNumber },
      })),
    };
    const deck = structuredClone(sampleDeck);
    deck.id = crypto.randomUUID();
    deck.title = "Graphs";
    deck.sourceReferences = [{ documentId: source.id }];
    const slides = deck.sections.flatMap((section) => section.slides);
    slides.forEach((slide, i) => {
      slide.sourceReferences = [{ documentId: source.id, segmentId: source.segments[i]!.id }];
      slide.title = "Graph " + (i + 1);
      slide.speakerNotes = "Teacher reminder " + (i + 1);
    });
    const requests: unknown[] = [];
    let saved: SlideDeck | undefined;
    const fetcher = vi.fn<typeof fetch>(async (url, options) => {
      if (url === "/api/v1/slides/generation/options") return Response.json(mode);
      if (url === "/api/v1/sources") return Response.json({ sources: [] });
      if (url === "/api/v1/sources/" + source.id)
        return Response.json({
          source,
          extractionSummary: {
            processed: 4,
            words: 8,
            affected: 0,
            groups: [{ category: "visual", locations: [], unlocated: true }],
          },
        });
      if (url === "/api/v1/slides/generate-deck") {
        const body = JSON.parse(String(options?.body));
        requests.push(body);
        if (body.config) return Response.json(deck);
        if (requests.length === 2) return Response.json([slides[0]]);
        return Response.json([
          { ...slides[2], title: "New comparison", speakerNotes: "Unexpected replacement" },
          { ...slides[1], title: "New divider" },
        ]);
      }
      if (options?.method === "PUT")
        saved = SlideDeckSchema.parse(JSON.parse(String(options.body)));
      return Response.json(saved);
    });
    vi.stubGlobal("fetch", fetcher);
    render(
      <MemoryRouter initialEntries={["/slides?source=" + source.id]}>
        <SlidesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("checkbox", { name: "Select the whole source" })).toBeChecked();
    expect(screen.getByRole("region", { name: "Extraction summary" })).toHaveTextContent(
      "Completed with limitations",
    );
    expect(screen.getByText("Images or diagrams may be missing.")).toBeVisible();
    expect(screen.queryByText("One diagram skipped.")).not.toBeInTheDocument();
    expect(screen.queryByText("Lesson 1")).not.toBeInTheDocument();
    const details = screen.getByRole("button", { name: "Advanced details", expanded: false });
    const calls = fetcher.mock.calls.length;
    fireEvent.click(details);
    expect(screen.getByText("One diagram skipped.")).toBeVisible();
    expect(screen.getByText("Another diagram skipped.")).toBeVisible();
    expect(screen.getByText("Lesson 1")).toBeVisible();
    fireEvent.click(details);
    expect(screen.queryByText("Lesson 1")).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(screen.queryByRole("checkbox", { name: /reviewed the extraction gaps/ })).toBeNull();
    expect(screen.getByText(/Generating confirms you reviewed the gaps/)).toBeVisible();
    const generate = screen.getByRole("button", { name: "Generate deck with AI" });
    expect(screen.getByText(disclosure)).toBeVisible();
    expect(screen.queryByText(/Gemini|Google/i)).not.toBeInTheDocument();
    expect(requests).toHaveLength(0);
    fireEvent.click(generate);
    const customize = await screen.findByRole("button", { name: "Customize with AI" });
    expect(saved).toEqual(deck);
    expect(requests).toEqual([
      {
        config: { title: "Graphs", sourceReferences: deck.sourceReferences },
        mode,
        acceptPartial: true,
        sendExtractedText: true,
      },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Review outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit titles" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Section 2 title" }), {
      target: { value: "Review examples" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply titles" }));
    expect(screen.getByRole("heading", { name: "Review examples" })).toBeVisible();
    expect(requests).toHaveLength(1);
    fireEvent.click(customize);
    expect(await screen.findByText(disclosure)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Simplify" }));
    fireEvent.click(screen.getByRole("button", { name: "Add an example" }));
    const instructions = screen.getByRole("textbox", { name: "Customization instructions" });
    expect((instructions as HTMLTextAreaElement).value).toMatch(
      /plain language[\s\S]*worked example/,
    );
    expect(screen.queryByText(/Gemini|Google/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /Slide numbers/ }), {
      target: { value: "2–3" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Customization instructions" }), {
      target: { value: "Compare the examples" },
    });
    const regenerate = screen.getByRole("button", { name: "Regenerate selected slides" });
    await waitFor(() => expect(regenerate).toBeEnabled());
    fireEvent.click(regenerate);
    expect(await screen.findByRole("alert")).toHaveTextContent("unchanged");
    expect(saved).toEqual(deck);
    fireEvent.click(regenerate);
    const review = await screen.findByRole("region", { name: "Review proposed changes" });
    expect(review).toHaveTextContent("New divider");
    expect(saved).toEqual(deck);
    fireEvent.click(screen.getByRole("button", { name: "Next change" }));
    expect(review).toHaveTextContent("New comparison");
    fireEvent.click(screen.getByRole("button", { name: "Previous change" }));
    expect(review).toHaveTextContent("New divider");
    expect(requests).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(saved).toEqual(deck);
    expect(screen.getByRole("textbox", { name: "Customization instructions" })).toHaveValue(
      "Compare the examples",
    );
    fireEvent.click(screen.getByRole("button", { name: "Regenerate selected slides" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply changes" }));
    await screen.findByRole("button", { name: "New divider" });
    expect(requests[1]).toMatchObject({
      selected: slides.slice(1, 3),
      instructions: "Compare the examples",
    });
    expect(screen.getByRole("button", { name: "Download PPTX" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save deck" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Download PPTX" })).toBeEnabled(),
    );
    const updated = saved!.sections.flatMap((section) => section.slides);
    expect(updated.map((slide) => slide.id)).toEqual(slides.map((slide) => slide.id));
    expect(updated[0]).toEqual(slides[0]);
    expect(updated[3]).toEqual(slides[3]);
    expect(updated[1]?.speakerNotes).toBe("Teacher reminder 2");
    expect(updated[2]?.title).toBe("New comparison");
    expect(updated[2]?.speakerNotes).toBe("Teacher reminder 3");
    expect(requests).toHaveLength(4);
  },
);

it("opens local drafting with the chosen source when AI is off and covers a longer lecture without a manual title", async () => {
  const source = {
    id: crypto.randomUUID(),
    fileName: "Class notes.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: Array.from({ length: 10 }, (_, i) => ({
      id: crypto.randomUUID(),
      text: "This is teaching point number " + (i + 1) + ".",
      locator: { kind: "pdf-page", pageNumber: i + 1 },
    })),
  };
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (url === "/api/v1/slides/generation/options") return Response.json(false);
    if (url === "/api/v1/sources") return Response.json({ sources: [] });
    if (url === "/api/v1/sources/" + source.id) return Response.json({ source });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter initialEntries={["/slides?source=" + source.id]}>
      <SlidesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/Live AI is off/)).toBeVisible();
  expect(await screen.findByRole("checkbox", { name: "Select the whole source" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
  expect(await screen.findByDisplayValue("This is teaching point number 10.")).toBeVisible();
  expect(screen.getAllByRole("textbox", { name: "Summary" }).length).toBeGreaterThanOrEqual(10);
  expect(screen.getAllByDisplayValue("Class notes").length).toBeGreaterThan(0);
  expect(
    fetcher.mock.calls.filter(([url]) => url === "/api/v1/slides/generation/options"),
  ).toHaveLength(1);
  expect(fetcher.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
});

it("previews a mock section offline and saves only the chosen range with educator notes intact", async () => {
  const deck = structuredClone(sampleDeck);
  deck.title = "[Deterministic mock] Data";
  const documentId = crypto.randomUUID();
  deck.sourceReferences = [{ documentId }];
  const original = deck.sections.flatMap((section) => section.slides);
  original.forEach((slide, i) => {
    slide.speakerNotes = "Educator note " + i;
    slide.sourceReferences = [{ documentId, segmentId: crypto.randomUUID() }];
  });
  let saved: SlideDeck | undefined;
  const fetcher = vi.fn<typeof fetch>(async (url, options) => {
    if (url !== "/api/v1/slides/" + deck.id) throw new Error("Unexpected provider request");
    if (options?.method === "PUT") saved = SlideDeckSchema.parse(JSON.parse(String(options.body)));
    return Response.json(saved ?? deck);
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter initialEntries={["/slides?deck=" + deck.id]}>
      <SlidesPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Customize mock slides" }));
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Select section");
  const range = screen.getByRole("textbox", { name: /Slide numbers/ });
  expect(range).toHaveValue("1-2");
  click("Regenerate selected slides");
  expect(screen.getByRole("region", { name: "Review proposed changes" })).toHaveTextContent(
    "1 of 2 selected",
  );
  click("Discard changes");
  expect(saved).toBeUndefined();
  fireEvent.change(screen.getByRole("textbox", { name: /Slide numbers/ }), {
    target: { value: "2-3" },
  });
  click("Regenerate selected slides");
  click("Apply changes");
  expect(screen.getByRole("button", { name: "Download PPTX" })).toBeDisabled();
  click("Save deck");
  await waitFor(() => expect(saved).toBeDefined());
  const updated = saved!.sections.flatMap((section) => section.slides);
  expect(updated.map((slide) => slide.speakerNotes)).toEqual(
    original.map((slide) => slide.speakerNotes),
  );
  expect(updated.map((slide) => slide.id)).toEqual(original.map((slide) => slide.id));
  expect(updated[0]).toEqual(original[0]);
  expect(updated[3]).toEqual(original[3]);
  expect(updated[1]?.subtitle).toContain(original[1]?.subtitle);
  expect(updated[1]).not.toEqual(original[1]);
  expect(updated[2]).not.toEqual(original[2]);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
    Array(2).fill("/api/v1/slides/" + deck.id),
  );
});

it("rejects invalid ranges and mismatched identities before replacing slides", () => {
  const slides = sampleDeck.sections.flatMap((section) => section.slides);
  expect(selectedSlides(slides, "4, 1-2,2")).toEqual([slides[0], slides[1], slides[3]]);
  for (const value of ["0", "3-2", "1,5", "2.5", "1-"])
    expect(selectedSlides(slides, value)).toEqual([]);
  expect(() => applyRevisions(sampleDeck, slides.slice(1, 2), slides.slice(2, 3))).toThrow();
});

it("blocks generation for a failed extraction and keeps technical details optional", async () => {
  const source = {
    id: crypto.randomUUID(),
    fileName: "scan.pdf",
    format: "pdf",
    status: "unusable",
    segments: [],
    warnings: [{ code: "NO_USABLE_TEXT", message: "Only image streams detected" }],
  };
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (url === "/api/v1/slides/generation/options") return Response.json("free-tier");
    if (url === "/api/v1/sources") return Response.json({ sources: [] });
    if (url === "/api/v1/sources/" + source.id) return Response.json({ source });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter initialEntries={["/slides?source=" + source.id]}>
      <SlidesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText("Failed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Generate deck with AI" })).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("searchable copy");
  expect(screen.queryByText("Only image streams detected")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Advanced details", expanded: false }));
  expect(screen.getByText("Only image streams detected")).toBeVisible();
  expect(fetcher.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
});
