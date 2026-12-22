import {
  checkSlideOutlineConformity,
  SlideGenerationConfigSchema,
  SlideOutlineSchema,
  SlideThemeIdSchema,
  SourceDocumentSchema,
  sourceReferenceResolves,
} from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  draftOutline,
  expandOutline,
  readablePdfSegments,
  syntheticSources,
} from "./draft-outline";
import { SlidesPage } from "./SlidesPage";

function openWorkflow(sourceId?: string) {
  render(
    <MemoryRouter
      initialEntries={[sourceId ? `/slides?mode=pdf&source=${sourceId}` : "/slides?mode=sample"]}
    >
      <SlidesPage />
    </MemoryRouter>,
  );
  if (!sourceId) fireEvent.click(screen.getByRole("button", { name: "Create a deck" }));
}

function enterDeckTitle(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Deck title" }), { target: { value } });
}

afterEach(() => vi.unstubAllGlobals());

describe("Slide outline workflow", () => {
  it("saves a locally drafted sample deck without references to browser-only sources", async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, options) =>
      options?.method === "PUT"
        ? Response.json(JSON.parse(String(options.body)))
        : Response.json({ sources: [] }),
    );
    vi.stubGlobal("fetch", fetcher);
    openWorkflow();
    enterDeckTitle("Practice deck");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Save deck" }));
    await screen.findByText("Deck saved. Reopen it from this URL.");
    const options = fetcher.mock.calls.find(([, request]) => request?.method === "PUT")?.[1];
    const deck = JSON.parse(String(options?.body)) as ReturnType<typeof expandOutline>;
    expect(deck.sourceReferences).toEqual([]);
    for (const section of deck.sections) {
      expect(section.sourceReferences).toEqual([]);
      for (const slide of section.slides) expect(slide.sourceReferences).toEqual([]);
    }
  });

  it("keeps a late rule in a four-point lecture draft unless the topic focus fills all slots", () => {
    const locator = { kind: "pdf-page", pageNumber: 1 } as const;
    const rule = "E → E + E";
    const texts = [
      "Expression composition",
      "Each sample combines expressions according to a rule.",
      "The first sample combines numbers.",
      "The second sample combines names.",
      "The third sample combines colors.",
      rule,
    ];
    const segments = texts.map((text) => ({ id: crypto.randomUUID(), text, locator }));
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Synthetic composition.pdf",
      format: "pdf",
      status: "ready",
      segments,
      warnings: [],
    });
    const config = { title: "Composition", sourceReferences: [{ documentId: source.id }] };
    const outline = draftOutline(config, [source], true);
    const slide = outline.sections[1]?.slides[0];
    expect(slide?.summary?.split("\n")).toEqual([...texts.slice(1, 4), rule]);
    expect(slide?.sourceReferences.map(({ segmentId }) => segmentId)).toEqual(
      segments.filter(({ text }) => text !== texts[4]).map(({ id }) => id),
    );

    const focused = draftOutline({ ...config, topicFocus: "sample" }, [source], true);
    expect(focused.sections[1]?.slides[0]?.summary?.split("\n")).toEqual(texts.slice(1, 5));
  });

  it("keeps PDF rules with their aligned examples and cites only the selected evidence", () => {
    const locator = { kind: "pdf-page", pageNumber: 2 } as const;
    const rows = [
      ["Expression rules", 0.08, 0.1, 0.49, 0.18],
      ["Expr → Term", 0.08, 0.3, 0.22, 0.35],
      ["seven", 0.38, 0.302, 0.48, 0.352],
      ["Expr → Term Operator Term", 0.08, 0.39, 0.34, 0.44],
      ["seven plus two", 0.38, 0.392, 0.57, 0.442],
      ["Expr → Nested", 0.08, 0.48, 0.24, 0.53],
      ["This is a separate note.", 0.38, 0.55, 0.67, 0.6],
    ] as const;
    const segments = rows.map(([text]) => ({ id: crypto.randomUUID(), text, locator }));
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Synthetic expression rules.pdf",
      format: "pdf",
      status: "ready",
      warnings: [],
      segments,
      ingestion: {
        version: 1,
        visualAssets: [],
        auxiliaryContent: [],
        unresolvedVisuals: [],
        segmentEvidence: rows.map(([, x0, y0, x1, y1], index) => ({
          segmentId: segments[index]?.id,
          kind: "text",
          origin: "native",
          provenance: {
            kind: "pdf",
            pageNumber: 2,
            granularity: "region",
            regionId: `rule-text-${index}`,
            bounds: { x0, y0, x1, y1 },
          },
        })),
      },
    });
    const documentId = source.id;
    const outline = draftOutline(
      { title: "Expressions", sourceReferences: [{ documentId }] },
      [source],
      true,
    );
    const planned = outline.sections[1]?.slides[0];
    expect(planned?.summary?.split("\n")).toEqual([
      "Expr → Term — seven",
      "Expr → Term Operator Term — seven plus two",
      "Expr → Nested",
      "This is a separate note.",
    ]);
    expect(planned?.sourceReferences).toEqual(
      segments.map(({ id }) => ({ documentId, segmentId: id })),
    );
    const deck = expandOutline(outline, "academic-clean", [source], true);
    expect(deck.sections[1]?.slides[0]?.speakerNotes).toBe(`Source: ${source.fileName}, page 2`);

    const selected = segments.filter((_, index) => index === 0 || index === 1 || index === 4);
    const sourceReferences = selected.map(({ id }) => ({ documentId, segmentId: id }));
    const limited = draftOutline({ title: "Expressions", sourceReferences }, [source], true);
    expect(limited.sections[1]?.slides[0]).toMatchObject({
      summary: "Expr → Term\nseven plus two",
      sourceReferences,
    });
  });

  it("rejoins varied PDF line spacing and keeps diagram fragments out of lecture bullets", () => {
    const locator = { kind: "pdf-page", pageNumber: 1 } as const;
    const rows = [
      ["How phrases combine", 0.08, 0.1, 0.44, 0.18],
      ["The speciﬁc phrases in", 0.08, 0.23, 0.8, 0.28],
      ["this example share a head and", 0.08, 0.273, 0.79, 0.323],
      ["form one larger phrase.", 0.08, 0.34, 0.47, 0.39],
      ["- Compare with “the green birch tree”.", 0.08, 0.393, 0.52, 0.443],
      ["Read the first phrase [the seedling]", 0.08, 0.51, 0.52, 0.56],
      ["Read the second phrase [the tree]", 0.08, 0.562, 0.52, 0.612],
      ["N Adj Adv", 0.58, 0.77, 0.68, 0.81],
      ["green birch tree", 0.56, 0.87, 0.7, 0.91],
    ] as const;
    const segments = rows.map(([text]) => ({ id: crypto.randomUUID(), text, locator }));
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Synthetic phrase lecture.pdf",
      format: "pdf",
      status: "partial",
      warnings: [{ code: "OMITTED_VISUAL_CONTENT", message: "Diagram omitted", locator }],
      segments,
      ingestion: {
        version: 1,
        visualAssets: [],
        auxiliaryContent: [],
        unresolvedVisuals: [
          {
            id: crypto.randomUUID(),
            reasonCode: "VISUAL_PROCESSING_DISABLED",
            explanation: "Diagram omitted",
            warningIndex: 0,
            provenance: {
              kind: "pdf",
              pageNumber: 1,
              granularity: "region",
              regionId: "diagram",
              bounds: { x0: 0.55, x1: 0.72, y0: 0.73, y1: 0.765 },
            },
          },
        ],
        segmentEvidence: rows.map(([, x0, y0, x1, y1], index) => ({
          segmentId: segments[index]?.id,
          kind: "text",
          origin: "native",
          provenance: {
            kind: "pdf",
            pageNumber: 1,
            granularity: "region",
            regionId: `text-${index}`,
            bounds: { x0, y0, x1, y1 },
          },
        })),
      },
    });
    const outline = draftOutline(
      { title: "Lecture", sourceReferences: [{ documentId: source.id }] },
      [source],
      true,
    );
    const slide = outline.sections[1]?.slides[0];
    expect(slide?.title).toBe("How phrases combine");
    expect(slide?.summary).toBe(
      "The specific phrases in this example share a head and form one larger phrase.\nCompare with “the green birch tree”.\nRead the first phrase [the seedling]\nRead the second phrase [the tree]",
    );
    expect(slide?.sourceReferences.map(({ segmentId }) => segmentId)).toEqual(
      segments.slice(0, 7).map(({ id }) => id),
    );
  });

  it("opens a lecture from the shared library and drafts only the selected text", async () => {
    const fileName = "Synthetic lecture.pdf";
    const rows = [
      { pageNumber: 1, y: 0.12, text: "Relations between words" },
      { pageNumber: 1, y: 0.3, text: "Labeled arcs connect heads" },
      { pageNumber: 1, y: 0.322, text: "to their dependents." },
      { pageNumber: 2, y: 0.3, text: "This evidence should stay out of the draft." },
    ].map((row) => ({ ...row, id: crypto.randomUUID() }));
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName,
      format: "pdf",
      status: "ready",
      warnings: [],
      segments: rows.map(({ id, pageNumber, text }) => ({
        id,
        text,
        locator: { kind: "pdf-page", pageNumber },
      })),
      ingestion: {
        version: 1,
        visualAssets: [],
        auxiliaryContent: [],
        unresolvedVisuals: [],
        segmentEvidence: rows.map(({ id, pageNumber, y }, index) => {
          return {
            segmentId: id,
            kind: "text",
            origin: "native",
            provenance: {
              kind: "pdf",
              pageNumber,
              granularity: "region",
              regionId: `lecture-${index}`,
              bounds: { x0: 0.1, x1: 0.6, y0: y, y1: y + 0.02 },
            },
          };
        }),
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) =>
        Promise.resolve(
          Response.json(
            path === "/api/v1/sources"
              ? {
                  sources: [
                    {
                      id: source.id,
                      fileName,
                      format: "pdf",
                      status: "ready",
                      segmentCount: 4,
                      warningCount: 0,
                      retainedVisualCount: 0,
                      unresolvedVisualCount: 0,
                    },
                  ],
                }
              : { source },
          ),
        ),
      ),
    );
    render(
      <MemoryRouter initialEntries={["/slides?mode=local"]}>
        <SlidesPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Upload document" })).toHaveAttribute(
      "href",
      "/ingestion",
    );
    fireEvent.click(await screen.findByRole("button", { name: `Open ${fileName}` }));
    const wholeSource = await screen.findByRole("checkbox", { name: "Select the whole source" });
    expect(wholeSource).toBeChecked();
    fireEvent.click(wholeSource);
    fireEvent.click(screen.getByText("Choose individual segments"));
    for (const { text } of rows.slice(0, 3)) {
      fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(text) }));
    }
    enterDeckTitle("Grammar summary");
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    const lectureSection = within(screen.getByRole("group", { name: "Section 2" }));
    expect(lectureSection.getByRole("textbox", { name: "Summary" })).toHaveValue(
      "Labeled arcs connect heads to their dependents.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Relations between words" }));
    expect(screen.getByRole("region", { name: "Speaker notes" })).toHaveTextContent(
      `Source: ${fileName}, page 1`,
    );
  });

  it.each(["local", "default"] as const)(
    "uses the backend mock from %s and confirms the edited outline separately",
    async (entry) => {
      const locator = { kind: "docx-paragraph", paragraphNumber: 1 };
      const source = SourceDocumentSchema.parse({
        id: crypto.randomUUID(),
        fileName: "Synthetic cache lesson.docx",
        format: "docx",
        status: "ready",
        warnings: [],
        segments: [
          { id: crypto.randomUUID(), text: "A cache stores frequently accessed values.", locator },
        ],
      });
      const fetcher = vi.fn((url: string, options?: RequestInit) => {
        if (url === "/api/v1/slides/generation/options")
          return Promise.resolve(Response.json(true));
        if (url === "/api/v1/slides/generate-outline") {
          const config = SlideGenerationConfigSchema.parse(JSON.parse(String(options?.body)));
          return Promise.resolve(
            Response.json({
              ...draftOutline(config, [source], true),
              title: "[Deterministic mock] Cache lesson",
            }),
          );
        }
        if (url === "/api/v1/slides/generate-deck") {
          const { outline, theme } = JSON.parse(String(options?.body)) as Record<string, unknown>;
          // The backend mock uses the cited excerpt, even after outline edits.
          const plan = SlideOutlineSchema.parse(outline);
          plan.sections[1]!.slides[0]!.summary = source.segments[0]!.text;
          return Promise.resolve(
            Response.json(expandOutline(plan, SlideThemeIdSchema.parse(theme), [source], true)),
          );
        }
        if (url === "/api/v1/sources") return Promise.resolve(Response.json({ sources: [] }));
        return Promise.resolve(Response.json({ source }));
      });
      vi.stubGlobal("fetch", fetcher);
      render(
        <MemoryRouter
          initialEntries={[`/slides?${entry === "local" ? "mode=local&" : ""}source=${source.id}`]}
        >
          <SlidesPage />
        </MemoryRouter>,
      );
      if (entry === "default") {
        fireEvent.click(await screen.findByRole("link", { name: "Try mock generation" }));
        expect(await screen.findByText(/No live AI requests or AI charges/)).toBeVisible();
      }
      await screen.findByRole("checkbox", { name: "Select the whole source" });
      if (entry === "local") {
        const provider = await screen.findByRole("checkbox", { name: /Use backend mock/ });
        expect(provider).not.toBeChecked();
        fireEvent.click(provider);
      }
      enterDeckTitle("Cache lesson");
      const count = screen.getByRole("textbox", { name: "Target slide count" });
      fireEvent.change(count, { target: { value: "25" } });
      fireEvent.click(
        screen.getByRole("button", {
          name: entry === "default" ? "Draft mock outline" : "Draft outline",
        }),
      );
      expect(screen.getByText("Mock decks support up to 24 slides.")).toBeVisible();
      expect(fetcher.mock.calls.some(([url]) => url.includes("generate-"))).toBe(false);
      fireEvent.change(count, { target: { value: "" } });
      fireEvent.click(
        screen.getByRole("button", {
          name: entry === "default" ? "Draft mock outline" : "Draft outline",
        }),
      );
      const outline = await screen.findByRole("group", { name: "Section 2" });
      expect(
        fetcher.mock.calls.filter(([url]) => url.includes("generate-")).map(([url]) => url),
      ).toEqual(["/api/v1/slides/generate-outline"]);

      fireEvent.change(within(outline).getByRole("textbox", { name: "Slide title" }), {
        target: { value: "Reviewed cache slide" },
      });
      fireEvent.change(within(outline).getByRole("textbox", { name: "Summary" }), {
        target: { value: "An educator's reviewed explanation." },
      });
      fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
      fireEvent.click(await screen.findByRole("button", { name: "Reviewed cache slide" }));
      expect(screen.getByText("An educator's reviewed explanation.")).toBeVisible();
      expect(screen.getByText("Mock deck · No live AI")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Customize with AI" })).toBeNull();
      expect(fetcher.mock.calls.some(([url]) => url.includes("refine-wording"))).toBe(false);
      const request = fetcher.mock.calls.find(([url]) => url === "/api/v1/slides/generate-deck");
      expect(JSON.parse(String(request?.[1]?.body))).not.toHaveProperty("mode");
      expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({
        outline: { sections: [expect.anything(), { slides: [{ title: "Reviewed cache slide" }] }] },
        sourceReferences: [{ documentId: source.id }],
      });
    },
  );

  it.each([
    { mode: "free-tier", failure: false },
    { mode: "free-tier", failure: true },
    { mode: "openai-compatible", failure: false },
  ])(
    "keeps the outline and deck local with optional $mode wording (provider failure: $failure)",
    async ({ mode, failure }) => {
      const source = SourceDocumentSchema.parse({
        id: crypto.randomUUID(),
        fileName: "Synthetic cache lesson.docx",
        format: "docx",
        status: "ready",
        warnings: [],
        segments: [
          {
            id: crypto.randomUUID(),
            text: "A cache stores frequently accessed values so requests can retrieve them quickly.",
            locator: { kind: "docx-paragraph", paragraphNumber: 1 },
          },
        ],
      });
      const original = "Frequently used values. Faster.";
      const enhanced = "A cache keeps frequently used values so requests can retrieve them faster.";
      const fetcher = vi.fn((url: string, _options?: RequestInit) => {
        if (url === "/api/v1/slides/generation/options")
          return Promise.resolve(Response.json(mode));
        if (url === "/api/v1/sources") return Promise.resolve(Response.json({ sources: [] }));
        if (url === "/api/v1/slides/refine-wording") {
          return Promise.resolve(
            failure
              ? Response.json(
                  { error: { code: "HTTP_ERROR", message: "The AI service was unavailable." } },
                  { status: 503 },
                )
              : Response.json({ summary: enhanced }),
          );
        }
        if (url === `/api/v1/sources/${source.id}`)
          return Promise.resolve(Response.json({ source }));
        throw new Error(`Unexpected request: ${url}`);
      });
      vi.stubGlobal("fetch", fetcher);
      render(
        <MemoryRouter initialEntries={[`/slides?mode=local&source=${source.id}`]}>
          <SlidesPage />
        </MemoryRouter>,
      );
      await screen.findByRole("checkbox", { name: "Select the whole source" });
      enterDeckTitle("Cache lesson");
      fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
      const outline = await screen.findByRole("group", { name: "Section 2" });
      expect(fetcher.mock.calls.some(([url]) => /generate-|refine-wording/.test(url))).toBe(false);
      fireEvent.change(within(outline).getByRole("textbox", { name: "Slide title" }), {
        target: { value: "Reviewed cache slide" },
      });
      fireEvent.change(within(outline).getByRole("combobox", { name: "Layout" }), {
        target: { value: "twoColumn" },
      });
      const summary = within(outline).getByRole("textbox", { name: "Summary" });
      fireEvent.change(summary, { target: { value: original } });
      const improve = await within(outline).findByRole("button", {
        name: "Improve wording with AI",
      });
      expect(improve).toHaveAccessibleDescription(/one|that slide’s summary/);
      if (mode === "openai-compatible") {
        expect(improve).toHaveAccessibleDescription(/your configured AI server/);
      }
      fireEvent.click(improve);
      if (failure) {
        expect(await screen.findByRole("alert")).toHaveTextContent("Your draft is still available");
        expect(summary).toHaveValue(original);
      } else {
        await screen.findByDisplayValue(enhanced);
      }
      expect(within(outline).getByRole("textbox", { name: "Slide title" })).toHaveValue(
        "Reviewed cache slide",
      );
      expect(within(outline).getByRole("combobox", { name: "Layout" })).toHaveValue("twoColumn");
      const requests = fetcher.mock.calls.filter(([url]) => /generate-|refine-wording/.test(url));
      expect(requests).toHaveLength(1);
      expect(JSON.parse(String(requests[0]?.[1]?.body))).toEqual({
        summary: original,
        sourceReferences: [{ documentId: source.id, segmentId: source.segments[0]!.id }],
        sendExtractedText: true,
        ...(mode === "openai-compatible" ? { mode } : { freeTier: true }),
      });

      fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
      fireEvent.click(await screen.findByRole("button", { name: "Reviewed cache slide" }));
      expect(await screen.findByText(failure ? original : enhanced)).toBeVisible();
      expect(screen.getByText(/Synthetic cache lesson.docx, paragraph 1/)).toBeVisible();
      expect(
        fetcher.mock.calls.filter(([url]) => /generate-|refine-wording/.test(url)),
      ).toHaveLength(1);
    },
  );

  it.each([
    { format: "docx", locator: { kind: "docx-paragraph", paragraphNumber: 3 }, label: "Paragraph" },
    { format: "pptx", locator: { kind: "pptx-slide", slideNumber: 3 }, label: "Slide" },
  ] as const)(
    "shows partial $format warnings and cites the selected excerpt in the preview",
    async ({ format, locator, label }) => {
      const fileName = `Synthetic heat lesson.${format}`;
      const selectedText = "Heat travels from warmer objects to cooler objects.";
      const excludedText = "An unrelated topic belongs to the next lesson.";
      const warning = "An illustration was omitted during extraction.";
      const source = SourceDocumentSchema.parse({
        id: crypto.randomUUID(),
        fileName,
        format,
        status: "partial",
        warnings: [{ code: "OMITTED_VISUAL_CONTENT", message: warning, locator }],
        segments: [
          { id: crypto.randomUUID(), text: selectedText, locator },
          {
            id: crypto.randomUUID(),
            text: excludedText,
            locator:
              locator.kind === "docx-paragraph"
                ? { ...locator, paragraphNumber: 4 }
                : { ...locator, slideNumber: 4 },
          },
        ],
      });
      vi.stubGlobal(
        "fetch",
        vi.fn((path: string) =>
          Promise.resolve(Response.json(path === "/api/v1/sources" ? { sources: [] } : { source })),
        ),
      );
      render(
        <MemoryRouter initialEntries={[`/slides?mode=local&source=${source.id}`]}>
          <SlidesPage />
        </MemoryRouter>,
      );
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select the whole source" }));
      fireEvent.click(screen.getByText("Choose individual segments"));
      fireEvent.click(screen.getByRole("checkbox", { name: /Heat travels/ }));
      enterDeckTitle("Heat summary");
      fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
      expect(screen.getByText("Images or diagrams may be missing.")).toBeVisible();
      const section = within(screen.getByRole("group", { name: "Section 2" }));
      expect(section.getByRole("textbox", { name: "Summary" })).toHaveValue(selectedText);
      expect(section.queryByDisplayValue(excludedText)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
      fireEvent.click(screen.getByRole("button", { name: `${label} 3` }));
      expect(screen.getByText("Images or diagrams may be missing.")).toBeVisible();
      expect(screen.getByRole("region", { name: "Speaker notes" })).toHaveTextContent(
        `Source: ${fileName}, ${label.toLowerCase()} 3`,
      );
    },
  );

  it("keeps a generated preview and its outline in the same order after adding and moving a slide", () => {
    openWorkflow();
    enterDeckTitle("Compare everyday data");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    click("Draft outline");
    click("Confirm and preview");
    click("Check the context");
    click("Add slide");
    const presets = within(screen.getByRole("group", { name: "Slide presets" }));
    fireEvent.click(presets.getByRole("button", { name: "Start with a question" }));
    const editor = within(screen.getByRole("form", { name: "Add a slide" }));
    fireEvent.change(editor.getByRole("textbox", { name: "Slide title" }), {
      target: { value: "What do you notice?" },
    });
    fireEvent.change(editor.getByRole("textbox", { name: "Description" }), {
      target: { value: "Ask learners to share an observation and explain their reasoning." },
    });
    click("Add slide to deck");
    click("Move slide up");
    click("Back to outline");

    const section = within(screen.getByRole("group", { name: "Section 2" }));
    expect(
      section
        .getAllByRole("textbox", { name: "Slide title" })
        .map((field) => (field as HTMLInputElement).value),
    ).toEqual(["Start with a question", "What do you notice?", "Check the context"]);
    click("Confirm and preview");
    click("What do you notice?");
    expect(screen.getByRole("article", { name: "What do you notice?" })).toHaveTextContent(
      "Ask learners to share an observation and explain their reasoning.",
    );
  });

  it("requires a source and a title and rejects an invalid target slide count", () => {
    openWorkflow();
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    expect(screen.getByText("Select at least one source.")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Deck title" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    enterDeckTitle("Compare everyday data");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Deck title" })).not.toHaveAttribute("aria-invalid");
    const count = screen.getByRole("textbox", { name: "Target slide count" });
    fireEvent.change(count, { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    expect(count).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Target slide count must be a positive safe integer")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Confirm and preview" })).toBeNull();

    fireEvent.change(count, { target: { value: "3" } });
    expect(count).not.toHaveAttribute("aria-invalid");
  });

  it("applies reviewed outlines and the separately chosen theme to the generated preview", () => {
    openWorkflow();
    enterDeckTitle("Compare everyday data");
    fireEvent.change(screen.getByRole("textbox", { name: "Topic focus" }), {
      target: { value: "Data literacy" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Intended audience" }), {
      target: { value: "First-year students" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Learning objectives" }), {
      target: { value: "Interpret rates\nCompare samples" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Target slide count" }), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    const partial = screen.getByRole("checkbox", { name: /Comparing rates.docx/ });
    fireEvent.click(partial);
    expect(screen.getByText("Images or diagrams may be missing.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));

    expect(screen.getByRole("heading", { name: "Review outline" })).toHaveFocus();
    expect(screen.getByText(/First-year students/)).toBeVisible();
    expect(screen.getByText("Images or diagrams may be missing.")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("3 planned slides");
    expect(screen.queryByRole("article")).toBeNull();

    const section = within(screen.getByRole("group", { name: "Section 2" }));
    const plannedSlide = within(section.getByRole("group", { name: "Slide 1" }));
    fireEvent.change(section.getByRole("textbox", { name: "Section title" }), {
      target: { value: "Checking comparisons" },
    });
    fireEvent.change(plannedSlide.getByRole("textbox", { name: "Slide title" }), {
      target: { value: "Choose a useful comparison" },
    });
    fireEvent.change(plannedSlide.getByRole("textbox", { name: "Summary" }), {
      target: { value: "Compare the same group over time." },
    });
    fireEvent.change(plannedSlide.getByRole("combobox", { name: "Layout" }), {
      target: { value: "twoColumn" },
    });
    fireEvent.click(section.getByRole("button", { name: "Add slide to section 2" }));
    expect(screen.getByRole("status")).toHaveTextContent("4 planned slides");
    fireEvent.click(screen.getByRole("radio", { name: "Deep Navy" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));

    expect(screen.getByRole("heading", { name: "Deck preview" })).toHaveFocus();
    expect(screen.getByText("Deep Navy")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Slide 1 of 4");
    expect(screen.getByText("Data literacy")).toBeVisible();
    expect(screen.getByRole("region", { name: "Speaker notes" })).toHaveTextContent(
      "Interpret rates Compare samples",
    );

    const contents = within(screen.getByRole("navigation", { name: "Deck contents" }));
    expect(contents.getByRole("heading", { name: "Checking comparisons" })).toBeVisible();
    fireEvent.click(contents.getByRole("button", { name: "Choose a useful comparison" }));
    const canvas = screen.getByRole("article", { name: "Choose a useful comparison" });
    expect(canvas.style.backgroundColor).toBe("rgb(11, 24, 50)");
    expect(within(canvas).getByRole("heading", { name: "Key idea" })).toBeVisible();
    expect(within(canvas).getByText("Compare the same group over time.")).toBeVisible();
    expect(contents.getByRole("button", { name: "New slide" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Slide design" }));
    fireEvent.click(screen.getByRole("radio", { name: "Warm Editorial" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to outline" }));
    expect(screen.getByRole("radio", { name: "Warm Editorial" })).toBeChecked();
    expect(screen.getByDisplayValue("Choose a useful comparison")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to settings" }));
    expect(screen.getByRole("checkbox", { name: /Comparing rates.docx/ })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Target slide count" })).toHaveValue("3");
    fireEvent.click(screen.getByRole("button", { name: "Resume outline" }));
    expect(screen.getByDisplayValue("Choose a useful comparison")).toBeVisible();
  });

  it("protects the minimum outline structure and keeps invalid titles in the editor", () => {
    openWorkflow();
    enterDeckTitle("Compare everyday data");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    expect(screen.getByRole("group", { name: "Section 3" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Remove section 3" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove section 2" }));
    expect(screen.getByRole("button", { name: "Remove section 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove slide 1 in section 1" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Slide title" }), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    expect(screen.getByRole("alert")).toHaveTextContent("every planned slide a title");
    expect(screen.getByRole("textbox", { name: "Slide title" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("keeps saved slide edits when reopening the same confirmed outline", () => {
    openWorkflow();
    enterDeckTitle("Compare everyday data");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit slide" }));
    const editor = within(screen.getByRole("form", { name: "Edit selected slide" }));
    fireEvent.change(editor.getByRole("textbox", { name: "Slide title" }), {
      target: { value: "Make fair comparisons" },
    });
    fireEvent.click(editor.getByRole("button", { name: "Save slide" }));
    expect(screen.getByRole("article", { name: "Make fair comparisons" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    expect(screen.getByRole("article", { name: "Make fair comparisons" })).toBeVisible();
  });

  it("retains permitted source references and produces a canonical conforming deck", () => {
    const [document] = syntheticSources;
    const segment = document?.segments[1];
    if (!document || !segment) throw new Error("Expected a sample document with two segments");
    const reference = { documentId: document.id, segmentId: segment.id };
    const config = SlideGenerationConfigSchema.parse({
      title: "Compare data",
      sourceReferences: [reference],
    });
    const outline = draftOutline(config, [document]);
    const deck = expandOutline(outline, "warm-editorial", [document]);

    expect(deck.outlineId).toBe(outline.id);
    expect(deck.theme).toBe("warm-editorial");
    expect(deck.sections.flatMap(({ slides }) => slides.map(({ title }) => title))).toEqual([
      "Compare data",
      "Check the context",
    ]);
    expect(deck.sections[1]?.slides[0]?.sourceReferences).toEqual([reference]);
    expect(sourceReferenceResolves(reference, document)).toBe(true);
    expect(checkSlideOutlineConformity(deck, outline).conforms).toBe(true);
  });

  it("turns an ingested test paper into editable points and keeps its citations through layout edits", async () => {
    const id = crypto.randomUUID();
    const segmentId = crypto.randomUUID();
    const bodyId = crypto.randomUUID();
    const source = SourceDocumentSchema.parse({
      id,
      fileName: "Plant science.pdf",
      format: "pdf",
      status: "partial",
      segments: [
        {
          id: crypto.randomUUID(),
          text: "Soil chemistry determines nutrient availability.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          id: segmentId,
          text: "Photosynthesis",
          locator: { kind: "pdf-page", pageNumber: 4 },
        },
        {
          id: bodyId,
          text: "Leaves use light energy to make sugars. Chlorophyll absorbs light.\n1. Explain why plants need light.\n2. Name the green pigment.",
          locator: { kind: "pdf-page", pageNumber: 4 },
        },
      ],
      warnings: [{ code: "OMITTED_VISUAL_CONTENT", message: "A diagram was skipped." }],
    });
    let saved: unknown;
    const fetcher = vi.fn<typeof fetch>(async (url, options) => {
      if (url === `/api/v1/sources/${id}`) return Response.json({ source });
      if (options?.method === "PUT") saved = JSON.parse(String(options.body)) as unknown;
      return Response.json(saved);
    });
    vi.stubGlobal("fetch", fetcher);

    openWorkflow(id);
    expect(screen.getByRole("textbox", { name: "Saved PDF source ID" })).toHaveValue(id);
    fireEvent.click(screen.getByRole("button", { name: "Load PDF" }));
    expect(await screen.findByRole("checkbox", { name: /Plant science.pdf/ })).toBeChecked();
    expect(screen.getByText("Images or diagrams may be missing.")).toBeVisible();
    fireEvent.click(screen.getByText("Choose pages (2 of 2 selected)"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Page 1" }));
    expect(screen.getByRole("checkbox", { name: "Page 4" })).toBeChecked();
    enterDeckTitle("Plant Biology");
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    const pdfSection = within(screen.getByRole("group", { name: "Section 2" }));
    expect(pdfSection.getAllByRole("textbox", { name: "Summary" })).toHaveLength(1);
    expect(pdfSection.getByRole("textbox", { name: "Summary" })).toHaveValue(
      [
        "Leaves use light energy to make sugars.",
        "Chlorophyll absorbs light.",
        "1. Explain why plants need light.",
        "2. Name the green pigment.",
      ].join("\n"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Photosynthesis" }));
    expect(screen.getByRole("article", { name: "Photosynthesis" })).toHaveTextContent(
      "Leaves use light energy to make sugars.",
    );
    expect(
      within(screen.getByRole("article", { name: "Photosynthesis" })).getAllByRole("listitem"),
    ).toHaveLength(4);
    expect(screen.getByRole("region", { name: "Speaker notes" })).toHaveTextContent(
      "Source: Plant science.pdf, page 4",
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit slide" }));
    const editor = within(screen.getByRole("form", { name: "Edit selected slide" }));
    fireEvent.change(editor.getByRole("combobox", { name: "Layout" }), {
      target: { value: "twoColumn" },
    });
    fireEvent.click(editor.getByRole("button", { name: "Swap columns" }));
    const left = within(editor.getByRole("group", { name: "Left column" }));
    expect(left.getByDisplayValue("1. Explain why plants need light.")).toBeVisible();
    fireEvent.click(editor.getByRole("button", { name: "Save slide" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to outline" }));
    expect(
      within(screen.getByRole("group", { name: "Section 2" })).getByRole("combobox", {
        name: "Layout",
      }),
    ).toHaveValue("twoColumn");
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));

    fireEvent.click(screen.getByRole("button", { name: "Save deck" }));
    expect(await screen.findByRole("button", { name: "Download PPTX" })).toBeEnabled();
    expect(saved).toMatchObject({
      title: "Plant Biology",
      sourceReferences: [
        { documentId: id, segmentId },
        { documentId: id, segmentId: bodyId },
      ],
      sections: [
        expect.anything(),
        {
          slides: [
            expect.objectContaining({
              title: "Photosynthesis",
              layout: "twoColumn",
              leftColumn: {
                content: {
                  blocks: [
                    {
                      type: "unorderedList",
                      items: [
                        { inlines: [{ type: "text", text: "1. Explain why plants need light." }] },
                        { inlines: [{ type: "text", text: "2. Name the green pigment." }] },
                      ],
                    },
                  ],
                },
              },
              sourceReferences: [
                { documentId: id, segmentId },
                { documentId: id, segmentId: bodyId },
              ],
              speakerNotes: "Source: Plant science.pdf, page 4",
            }),
          ],
        },
      ],
    });
  });

  it("prioritizes topic-matching pages and later points when the draft is limited", () => {
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Practice paper.pdf",
      format: "pdf",
      status: "ready",
      warnings: [],
      segments: [
        {
          id: crypto.randomUUID(),
          text: "Explain soil erosion.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          id: crypto.randomUUID(),
          text: "Read the prompt. Record the date. Check the clock. Write your name.\n5. Explain how chlorophyll absorbs light.",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
    });
    const outline = draftOutline(
      SlideGenerationConfigSchema.parse({
        title: "Review",
        topicFocus: "chlorophyll",
        targetSlideCount: 2,
        sourceReferences: [{ documentId: source.id }],
      }),
      [source],
    );
    const planned = outline.sections[1]?.slides[0];
    expect(planned?.title).toBe("Page 2");
    expect(planned?.summary?.split("\n")).toEqual([
      "Read the prompt.",
      "Record the date.",
      "Check the clock.",
      "5. Explain how chlorophyll absorbs light.",
    ]);
  });

  it("skips cover instructions and keeps wrapped exam questions, subparts and marks in the same point", () => {
    const continuation =
      "Use the results to explain why the measurements taken at the start of the experiment are needed for comparison.";
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Exam practice.pdf",
      format: "pdf",
      status: "ready",
      warnings: [],
      segments: [
        {
          id: crypto.randomUUID(),
          text: "General instructions\n1. Write your name on the answer sheet.\n2. Answer all questions.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
        {
          id: crypto.randomUUID(),
          text: "Section A\n3(a) Explain what happened when",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
        {
          id: crypto.randomUUID(),
          text: `the sample was heated. ${continuation}`,
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
        {
          id: crypto.randomUUID(),
          text: "3(b) State one control variable and explain why the results can be compared.\n(ii) Give one limitation of the method. [5 marks]\n4. Give one example.\nPage 2 of 2",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
    });
    const config = SlideGenerationConfigSchema.parse({
      title: "Review",
      sourceReferences: [{ documentId: source.id }],
    });
    const outline = draftOutline(config, [source]);
    const questions = outline.sections[1]?.slides;
    expect(questions?.map(({ title }) => title)).toEqual(["Question 3", "Question 4"]);
    expect(questions?.[0]?.summary?.split("\n")).toEqual([
      `(a) Explain what happened when the sample was heated. ${continuation}`,
      "(b) State one control variable and explain why the results can be compared. (ii) Give one limitation of the method. [5 marks]",
    ]);
    expect(questions?.[1]?.summary).toBe("Give one example.");
    expect(
      expandOutline(outline, "academic-clean", [source]).sections[1]?.slides[0]?.speakerNotes,
    ).toBe("Source: Exam practice.pdf, page 2");
  });

  it("removes repeated PDF margins and preserves questions and marks across selected page boundaries", () => {
    const rows: ReadonlyArray<readonly [page: number, text: string, y?: number]> = [
      [1, "Course reference", 0.06],
      [1, "Draft examination"],
      [1, "1", 0.94],
      [1, "1"],
      [1, "Instructions: Answer every question."],
      [2, "Course reference", 0.06],
      [2, "…3/-", 0.89],
      [2, "2", 0.94],
      [2, "1. (a) Describe how the instrument works."],
      [2, "(i) Identify the moving parts."],
      [3, "Course reference", 0.06],
      [3, "( 3/100)", 0.1],
      [3, "(b) Explain how to calibrate it."],
      [3, "(5/100)"],
      [3, "2 (a) Record what you expect to observe."],
      [4, "Course reference", 0.06],
      [4, "4", 0.94],
      [4, "( 3/100)", 0.1],
      [4, "(b) Explain the result."],
      [4, "(5/100)"],
      [5, "Course reference", 0.06],
    ];
    const segments = rows.map(([pageNumber, text]) => ({
      id: crypto.randomUUID(),
      text,
      locator: { kind: "pdf-page", pageNumber },
    }));
    const source = SourceDocumentSchema.parse({
      id: crypto.randomUUID(),
      fileName: "Numbered practice.pdf",
      format: "pdf",
      status: "ready",
      warnings: [],
      segments,
      ingestion: {
        version: 1,
        visualAssets: [],
        auxiliaryContent: [],
        unresolvedVisuals: [],
        segmentEvidence: segments.map(({ id, locator }, index) => {
          const y = rows[index]?.[2] ?? 0.35;
          return {
            segmentId: id,
            kind: "text",
            origin: "native",
            provenance: {
              kind: "pdf",
              pageNumber: locator.pageNumber,
              granularity: "region",
              regionId: `segment-${index}`,
              bounds: { x0: 0.1, x1: 0.4, y0: y, y1: y + 0.02 },
            },
          };
        }),
      },
    });
    expect(readablePdfSegments(source).filter(({ text }) => text === "1")).toHaveLength(1);
    const config = SlideGenerationConfigSchema.parse({
      title: "Review",
      sourceReferences: [{ documentId: source.id }],
    });
    const outline = draftOutline(config, [source]);
    expect(outline.sections[1]?.slides.map(({ title, summary }) => [title, summary])).toEqual([
      [
        "Question 1",
        "(a) Describe how the instrument works. (i) Identify the moving parts. ( 3/100)\n(b) Explain how to calibrate it. (5/100)",
      ],
      [
        "Question 2",
        "(a) Record what you expect to observe. ( 3/100)\n(b) Explain the result. (5/100)",
      ],
    ]);
    const deck = expandOutline(outline, "academic-clean", [source]);
    expect(deck.sections[1]?.slides.map(({ speakerNotes }) => speakerNotes)).toEqual([
      "Source: Numbered practice.pdf, page 2\nSource: Numbered practice.pdf, page 3",
      "Source: Numbered practice.pdf, page 3\nSource: Numbered practice.pdf, page 4",
    ]);

    const selectedPages = new Set([2, 4]);
    const selected = draftOutline(
      {
        ...config,
        sourceReferences: segments.flatMap(({ id, locator }) =>
          selectedPages.has(locator.pageNumber) ? [{ documentId: source.id, segmentId: id }] : [],
        ),
      },
      [source],
    );
    expect(selected.sections[1]?.slides.map(({ title, summary }) => [title, summary])).toEqual([
      ["Question 1", "(a) Describe how the instrument works. (i) Identify the moving parts."],
      ["Question continued (page 4)", "(b) Explain the result. (5/100)"],
    ]);
  });

  it("refuses an image-only PDF while leaving the sample sources available", async () => {
    const id = crypto.randomUUID();
    const source = SourceDocumentSchema.parse({
      id,
      fileName: "Image only.pdf",
      format: "pdf",
      status: "unusable",
      segments: [],
      warnings: [{ code: "NO_USABLE_TEXT", message: "No usable text in PDF." }],
    });
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ source })));
    openWorkflow(id);
    fireEvent.click(screen.getByRole("button", { name: "Load PDF" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Image-only PDFs cannot be drafted");
    expect(screen.queryByRole("checkbox", { name: /Image only.pdf/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Reading data.pdf" })).toBeEnabled();
  });
});
