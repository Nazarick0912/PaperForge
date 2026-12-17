import { SlideDeckSchema, type SlideDeck } from "@paperforge/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { sampleDeck } from "./sample-deck";
import { SlidesPage } from "./SlidesPage";
import { selectedSlides, applyRevisions } from "./CustomizeSlides";

afterEach(() => vi.unstubAllGlobals());

it("opens the complete source by default, saves once, and sends only a selected range for revision", async () => {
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
  });
  const requests: unknown[] = [];
  let saved: SlideDeck | undefined;
  const fetcher = vi.fn<typeof fetch>(async (url, options) => {
    if (url === "/api/v1/slides/generation/options") return Response.json("free-tier");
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
        { ...slides[2], title: "New comparison" },
        { ...slides[1], title: "New divider" },
      ]);
    }
    if (options?.method === "PUT") saved = SlideDeckSchema.parse(JSON.parse(String(options.body)));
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
  const generate = screen.getByRole("button", { name: "Generate deck with AI" });
  expect(screen.getByText(/external AI service/)).toBeVisible();
  expect(screen.queryByText(/Gemini|Google/i)).not.toBeInTheDocument();
  expect(requests).toHaveLength(0);
  fireEvent.click(generate);
  const customize = await screen.findByRole("button", { name: "Customize with AI" });
  expect(saved).toEqual(deck);
  expect(requests).toEqual([
    {
      config: { title: "Graphs", sourceReferences: deck.sourceReferences },
      mode: "free-tier",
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
  expect(screen.getByText(/external AI service/)).toBeVisible();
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
  await screen.findByRole("button", { name: "New divider" });
  expect(requests[1]).toMatchObject({
    selected: slides.slice(1, 3),
    instructions: "Compare the examples",
  });
  expect(screen.getByRole("button", { name: "Download PPTX" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Save deck" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Download PPTX" })).toBeEnabled());
  const updated = saved!.sections.flatMap((section) => section.slides);
  expect(updated.map((slide) => slide.id)).toEqual(slides.map((slide) => slide.id));
  expect(updated[0]).toEqual(slides[0]);
  expect(updated[3]).toEqual(slides[3]);
  expect(updated[2]?.title).toBe("New comparison");
  expect(requests).toHaveLength(3);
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
