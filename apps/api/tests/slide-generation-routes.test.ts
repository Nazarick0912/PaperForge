import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SlideDeckSchema, SlideOutlineSchema } from "@paperforge/shared";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { providerTitles } from "../src/modules/slides/provider-titles.js";
import { createGeminiSlideRefiner } from "../src/modules/slides/gemini-slide-refiner.js";
import {
  createFreeTierGeminiSlideTransport,
  createGuardedGeminiSlideTransport,
  type GeminiSlideTransport,
  type GeminiSlideRequest,
} from "../src/services/ai/gemini-slide-transport.js";
import { extractNativeDocxDocument } from "../src/services/documents/office/docx-extractor.js";
import { extractNativePptxDocument } from "../src/services/documents/office/pptx-extractor.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { buildSimplePptx } from "./helpers/synthetic-pptx.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

const first = "A cache stores frequently accessed values for quicker retrieval.";
const second = "An eviction policy chooses which values to discard as storage fills.";
const excluded = "Synthetic sentinel paragraph about an unselected topic.";
const wordingPath = "/api/v1/slides/refine-wording";
let root: string;
let local: ReturnType<typeof openLocalPersistence>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-slide-generation-"));
  local = openLocalPersistence(root);
});

afterEach(() => {
  vi.unstubAllGlobals();
  local.close();
  rmSync(root, { recursive: true, force: true });
});

function setup(
  refineWording?: ReturnType<typeof createGeminiSlideRefiner>,
  freeTier = false,
  transport?: GeminiSlideTransport,
  provider: "mock" | "gemini" | "default" = transport || refineWording ? "gemini" : "default",
) {
  const bytes = buildSimpleDocx([first, second, excluded]);
  const source = extractNativeDocxDocument({
    fileName: "Synthetic cache lesson.docx",
    content: bytes,
  });
  asTestOwner(local, () => local.persistSourceImport(source, bytes, () => {}));
  const config = {
    title: "Caching basics",
    topicFocus: "cache and eviction",
    targetSlideCount: 2,
    sourceReferences: source.segments.slice(0, 2).map(({ id }) => ({
      documentId: source.id,
      segmentId: id,
    })),
  };
  const refinement = {
    summary: "Frequently used. Quick retrieval.",
    sourceReferences: [config.sourceReferences[0]],
    sendExtractedText: true,
  };
  const env = parseEnv({
    NODE_ENV: "production",
    AI_PROVIDER: provider === "default" ? undefined : provider,
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: String(provider === "gemini"),
    PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED: String(freeTier),
    PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED: String(!freeTier && Boolean(transport || refineWording)),
    GEMINI_API_KEY: crypto.randomUUID(),
    PAPERFORGE_AI_USD_TO_MYR: "4.5",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "20000000",
  });
  const app = createApp(env, {
    auth: testAuth(local.repositories),
    slideDecks: local.repositories.slideDecks,
    slideAuthoring: { sources: local.repositories.sources, refineWording, freeTier, transport },
  });
  const localHost = { host: "127.0.0.1:3000" };
  const send = (
    path: string,
    body: unknown,
    method: "POST" | "PUT" = "POST",
    origin = "http://127.0.0.1:3000",
  ) =>
    app.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        host: "127.0.0.1:3000",
        origin,
        "X-PaperForge-Intent": "slide-authoring",
      },
      body: JSON.stringify(body),
    });
  return { source, config, refinement, send, app, localHost };
}

function providerResponse(value: object) {
  return Response.json({
    modelVersion: "gemini-4-hydrogen",
    candidates: [
      {
        content: { role: "model", parts: [{ text: JSON.stringify(value) }] },
        finishReason: "STOP",
      },
    ],
    usageMetadata: {
      promptTokenCount: 120,
      cachedContentTokenCount: 0,
      candidatesTokenCount: 40,
      thoughtsTokenCount: 10,
      totalTokenCount: 170,
    },
  });
}

function paidTransport(availableMonthlyBudgetMicroMyr = 20_000_000) {
  return createGuardedGeminiSlideTransport({
    apiKey: "fake-test-key",
    usdToMyrRate: 4.5,
    availableMonthlyBudgetMicroMyr,
    ledger: local.usageLedger,
  });
}

function slideUsage() {
  return local.usageLedger.listForOperationAndMonth(
    "slide-generation",
    new Date().toISOString().slice(0, 7),
  );
}

it("uses an extracted synthetic DOCX to draft, confirm, cite, and explicitly save a mock deck", async () => {
  const transport = vi.fn<GeminiSlideTransport>();
  const { config, send, app } = setup(undefined, false, transport);
  const response = await send("/api/v1/slides/generate-outline", config);
  expect(response.status).toBe(200);
  const outline = SlideOutlineSchema.parse(await response.json());
  expect(outline.title).toContain("Deterministic mock");
  expect(JSON.stringify(outline)).not.toContain(excluded);
  outline.sections[0]!.slides[0]!.title = "Reviewed cache heading";
  const built = await send("/api/v1/slides/generate-deck", {
    outline,
    theme: "deep-navy",
    sourceReferences: config.sourceReferences,
  });
  expect(built.status).toBe(200);
  const deck = SlideDeckSchema.parse(await built.json());
  expect(deck.theme).toBe("deep-navy");
  for (const slide of deck.sections.flatMap((section) => section.slides)) {
    expect(slide.sourceReferences.length).toBeGreaterThan(0);
    for (const citation of slide.sourceReferences)
      expect(config.sourceReferences).toContainEqual(citation);
  }
  expect(deck.title).toContain("[Deterministic mock]");
  expect(transport).not.toHaveBeenCalled();
  expect(slideUsage()).toHaveLength(0);
  expect(deck.sections[0]!.slides[0]).toMatchObject({
    title: "Reviewed cache heading",
    speakerNotes: expect.stringContaining("Source: Synthetic cache lesson.docx, paragraph 1"),
  });
  const path = `/api/v1/slides/${deck.id}`;
  expect((await app.request(path, { headers: { host: "127.0.0.1:3000" } })).status).toBe(404);
  expect((await send(path, deck, "PUT")).status).toBe(200);
  const exported = await app.request(`${path}/export.pptx`, {
    headers: { host: "127.0.0.1:3000" },
  });
  expect(exported.status).toBe(200);
  const archive = await JSZip.loadAsync(await exported.arrayBuffer());
  const slideXml = await archive.file("ppt/slides/slide1.xml")!.async("string");
  const title = [...slideXml.matchAll(/<a:t>([^<]+)<\/a:t>/g)].map(([, run]) => run).join(" ");
  expect(title.replace(/\s+/g, " ")).toContain("Reviewed cache heading");
  const notesXml = await archive.file("ppt/notesSlides/notesSlide1.xml")!.async("string");
  expect(notesXml).toContain("Source: Synthetic cache lesson.docx, paragraph 1");
});

it("drafts within a slide limit and rejects a limit beside an exact count", async () => {
  const { config, send } = setup(undefined, false, undefined, "mock");
  const url = "/api/v1/slides/generate-outline";
  const { targetSlideCount, ...rest } = config;
  for (const [maxSlideCount, expected] of [
    [2, 2],
    [100, 3],
  ]) {
    const response = await send(url, { ...rest, maxSlideCount });
    expect(response.status).toBe(200);
    const { sections } = SlideOutlineSchema.parse(await response.json());
    expect(sections.flatMap((section) => section.slides)).toHaveLength(expected!);
  }
  for (const lengths of [
    { targetSlideCount, maxSlideCount: 2 },
    { maxSlideCount: 0 },
    { maxSlideCount: 101 },
  ])
    expect((await send(url, { ...rest, ...lengths })).status).toBe(400);
});

it("refines cited text from a synthetic PPTX without sending private speaker notes", async () => {
  const bytes = buildSimplePptx({ includeSpeakerNotes: true });
  const source = extractNativePptxDocument({ fileName: "Synthetic deck.pptx", content: bytes });
  asTestOwner(local, () => local.persistSourceImport(source, bytes, () => {}));
  const transport = vi.fn(async (_request: GeminiSlideRequest) =>
    JSON.stringify({ points: ["Review the source slide."] }),
  );
  const { send } = setup(createGeminiSlideRefiner(transport), true);
  const response = await send(wordingPath, {
    sourceReferences: source.segments.map(({ id }) => ({ documentId: source.id, segmentId: id })),
    sendExtractedText: true,
    freeTier: true,
  });
  expect(response.status).toBe(200);
  expect(transport).toHaveBeenCalledOnce();
  const { contents } = transport.mock.calls[0]![0];
  expect(contents).toContain("Slide One");
  expect(contents).not.toContain("Private speaker note");
});

it.each([
  { mode: "funded", freeTier: false, capability: true },
  { mode: "Free Tier", freeTier: true, capability: "free-tier" },
])(
  "uses one bounded Gemini call to rewrite only cited wording in $mode mode",
  async ({ freeTier, capability }) => {
    const points = [
      "A cache keeps frequently used values so requests can retrieve them more quickly.",
    ];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(providerResponse({ points }));
    vi.stubGlobal("fetch", fetcher);
    const transport = freeTier
      ? createFreeTierGeminiSlideTransport("fake-test-key")
      : paidTransport();
    const { source, refinement, send, app } = setup(createGeminiSlideRefiner(transport), freeTier);
    expect(
      await (
        await app.request("/api/v1/slides/generation/options", {
          headers: { host: "127.0.0.1:3000" },
        })
      ).json(),
    ).toBe(capability);
    const input = { ...refinement, ...(freeTier ? { freeTier: true } : {}) };
    expect((await send(wordingPath, { ...input, sendExtractedText: false })).status).toBe(400);
    expect(
      (await send(wordingPath, { ...refinement, ...(freeTier ? {} : { freeTier: true }) })).status,
    ).toBe(422);
    expect(
      (await send(wordingPath, { ...input, sourceReferences: [{ documentId: source.id }] })).status,
    ).toBe(422);
    expect(
      (
        await send(wordingPath, {
          ...input,
          sourceReferences: [{ documentId: crypto.randomUUID(), segmentId: crypto.randomUUID() }],
        })
      ).status,
    ).toBe(422);
    expect((await send(wordingPath, input, "POST", "https://example.invalid")).status).toBe(403);
    expect((await send("/api/v1/slides/generate-gemini-outline", input)).status).toBe(404);
    expect((await send("/api/v1/slides/generate-gemini-deck", input)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
    const reply = await send(wordingPath, input);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ summary: points[0] });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toMatch(
      freeTier
        ? /^https:\/\/generativelanguage.googleapis.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent/
        : /^https:\/\/generativelanguage.googleapis.com\/v1beta\/models\/gemini-4-hydrogen:generateContent/,
    );
    const body = JSON.parse(String(init?.body));
    expect(body.generationConfig).toMatchObject({
      maxOutputTokens: 512,
      responseMimeType: "application/json",
      responseJsonSchema: { required: ["points"] },
    });
    expect(JSON.parse(body.contents[0].parts[0].text)).toMatchObject({
      draft: refinement.summary,
      citedText: [{ text: first, source: 1 }],
    });
    expect(slideUsage()).toHaveLength(freeTier ? 0 : 1);
    if (!freeTier) {
      expect(slideUsage()[0]).toMatchObject({
        accountingState: "measured",
        transportState: "completed",
      });
    }
  },
);

it("rejects provider changes to anything other than wording", async () => {
  const transport = vi.fn(async () =>
    JSON.stringify({ points: ["Cache text."], layout: "twoColumn" }),
  );
  const { refinement, send } = setup(createGeminiSlideRefiner(transport));
  expect((await send(wordingPath, refinement)).status).toBe(502);
  expect(transport).toHaveBeenCalledOnce();
});

it("reports a Free Tier quota error without a retry or paid reservation", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json(
        { error: { status: "RESOURCE_EXHAUSTED", message: "Provider quota details" } },
        { status: 429 },
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  const { refinement, send } = setup(
    createGeminiSlideRefiner(createFreeTierGeminiSlideTransport("fake-test-key")),
    true,
  );
  const reply = await send(wordingPath, { ...refinement, freeTier: true });
  expect(reply.status).toBe(429);
  const message = await reply.text();
  expect(message).toContain("AI usage limit");
  expect(message).not.toMatch(/Gemini|Google|Free Tier/i);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(slideUsage()).toHaveLength(0);
});

it("refuses Gemini wording when disabled or the shared budget cannot fund a reservation", async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  const disabled = setup();
  expect((await disabled.send(wordingPath, disabled.refinement)).status).toBe(503);
  const funded = setup(createGeminiSlideRefiner(paidTransport(1)));
  expect((await funded.send(wordingPath, funded.refinement)).status).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps a cancelled paid request in the ledger until its provider response settles", async () => {
  let respond!: (response: Response) => void;
  const reply = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(reply);
  vi.stubGlobal("fetch", fetcher);
  const transport = paidTransport();
  const controller = new AbortController();
  const input: GeminiSlideRequest = {
    systemInstruction: "Polish the wording from this synthetic evidence.",
    contents: first,
    responseMimeType: "application/json",
    responseJsonSchema: { type: "object" },
  };
  const attempt = transport(input, controller.signal);
  const cancelled = expect(attempt).rejects.toMatchObject({ code: "CANCELLED" });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  controller.abort();
  await cancelled;
  expect(local.usageLedger.hasActiveExamTransport()).toBe(true);
  await expect(transport(input)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  expect(fetcher).toHaveBeenCalledOnce();
  respond(providerResponse({ points: [first] }));
  await vi.waitFor(() => expect(local.usageLedger.hasActiveTransport()).toBe(false));
  expect(slideUsage()).toMatchObject([
    {
      accountingState: "measured",
      transportState: "completed",
      outcomeCategory: "cancelled-after-dispatch",
    },
  ]);
});
const deckPath = "/api/v1/slides/generate-deck";
const consent = { mode: "free-tier", sendExtractedText: true };
const contentSlide = {
  id: 1,
  section: "Caching",
  title: "Fast retrieval",
  layout: "titleAndContent",
  points: [first],
  refs: [1],
};
const comparison = {
  id: 2,
  section: "Choices",
  title: "Eviction",
  layout: "twoColumn",
  leftHeading: "Capacity",
  points: ["Limited storage"],
  rightHeading: "Policy",
  right: [second],
  refs: [2],
};

it.each(["default", "mock"] as const)(
  "keeps both slide transports offline under the %s provider despite slide flags",
  async (provider) => {
    for (const freeTier of [true, false]) {
      const transport = vi.fn<GeminiSlideTransport>();
      const { config, send, app, refinement } = setup(
        createGeminiSlideRefiner(transport),
        freeTier,
        transport,
        provider,
      );
      expect(
        await (
          await app.request("/api/v1/slides/generation/options", {
            headers: { host: "127.0.0.1:3000" },
          })
        ).json(),
      ).toBe(false);
      const input = { ...consent, mode: freeTier ? "free-tier" : "funded" };
      expect((await send(deckPath, { ...input, config, acceptPartial: false })).status).toBe(503);
      expect(
        (await send(wordingPath, { ...refinement, freeTier: freeTier || undefined })).status,
      ).toBe(503);
      expect((await send("/api/v1/slides/generate-outline", config)).status).toBe(200);
      expect(transport).not.toHaveBeenCalled();
      expect(slideUsage()).toHaveLength(0);
    }
  },
);

it("generates a complete cited deck in one SDK request, caches it, revises only selected evidence and exports locally", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(providerResponse({ slides: [contentSlide, comparison] }))
    .mockResolvedValueOnce(
      providerResponse({
        slides: [
          {
            ...contentSlide,
            title: "Revised retrieval",
            example: "Reuse a frequently accessed value.",
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  const { config, send, app } = setup(
    undefined,
    true,
    createFreeTierGeminiSlideTransport("fake-test-key"),
  );
  const input = { ...consent, config, acceptPartial: false };
  expect((await send(deckPath, input, "POST", "https://other.invalid")).status).toBe(403);
  expect((await send(deckPath, { ...input, mode: "funded" })).status).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
  const response = await send(deckPath, input);
  expect(response.status).toBe(200);
  const deck = SlideDeckSchema.parse(await response.json());
  expect(deck.sections).toHaveLength(2);
  expect(deck.sections[1]?.slides[0]?.speakerNotes).toContain("paragraph 2");
  expect((await send(deckPath, input)).status).toBe(200);
  expect(fetcher).toHaveBeenCalledOnce();
  const firstBody = String(fetcher.mock.calls[0]?.[1]?.body);
  expect(firstBody).toContain(first);
  expect(firstBody).toContain(second);
  expect(firstBody).not.toContain(excluded);
  const original = deck.sections[0]!.slides[0]!;
  original.speakerNotes = "Sensitive teacher note";
  const revision = await send(deckPath, {
    ...consent,
    selected: [original],
    instructions: "Give a short example",
  });
  expect(revision.status).toBe(200);
  const [changed] = (await revision.json()) as unknown[];
  expect(changed).toMatchObject({
    id: original.id,
    outlineSlideId: original.outlineSlideId,
    title: "Revised retrieval",
    speakerNotes: original.speakerNotes,
  });
  const revisedBody = String(fetcher.mock.calls[1]?.[1]?.body);
  expect(revisedBody).toContain(first);
  expect(revisedBody).not.toContain(second);
  expect(revisedBody).not.toContain("Sensitive teacher note");
  const saved = SlideDeckSchema.parse({
    ...deck,
    sections: [{ ...deck.sections[0], slides: [changed] }, deck.sections[1]],
  });
  const path = "/api/v1/slides/" + deck.id;
  expect((await send(path, saved, "PUT")).status).toBe(200);
  const archive = await JSZip.loadAsync(
    await (
      await app.request(path + "/export.pptx", { headers: { host: "127.0.0.1:3000" } })
    ).arrayBuffer(),
  );
  expect(await archive.file("ppt/slides/slide1.xml")!.async("string")).toContain(
    "Revised retrieval",
  );
  expect(await archive.file("ppt/notesSlides/notesSlide1.xml")!.async("string")).toContain(
    "Sensitive teacher note",
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(slideUsage()).toHaveLength(0);
});

it("keeps the file-derived title local, removes repeated points and preserves unchanged rich text on revision", async () => {
  const transport = vi
    .fn<GeminiSlideTransport>()
    .mockResolvedValueOnce(
      JSON.stringify({
        slides: [{ ...contentSlide, points: [first, first], example: first }, comparison],
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ slides: [{ ...contentSlide, title: "An edited title" }, comparison] }),
    );
  const { config, send, app } = setup(undefined, true, transport);
  const title = "Synthetic Cache_Lesson (2)";
  const result = await send(deckPath, {
    ...consent,
    config: { ...config, title },
    acceptPartial: false,
  });
  const deck = SlideDeckSchema.parse(await result.json());
  expect(deck.title).toBe(title);
  expect(transport.mock.calls[0]![0].contents).not.toContain(title);
  const [body, columns] = deck.sections.flatMap((section) => section.slides);
  if (body?.layout !== "titleAndContent" || columns?.layout !== "twoColumn")
    throw new Error("Expected both teaching layouts");
  expect(body.body.blocks[0]).toMatchObject({ items: [{ inlines: [{ text: first }] }] });
  body.subtitle = "Instructor subtitle";
  body.speakerNotes = "Pause for questions.";
  columns.speakerNotes = "Discuss both columns.";
  body.body = {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text: first, marks: ["italic"] }] }],
  };
  columns.leftColumn.heading = "Capacity";
  columns.rightColumn.heading = "Policy";
  columns.rightColumn.content = {
    blocks: [
      {
        type: "orderedList",
        items: [{ inlines: [{ type: "text", text: second, marks: ["bold"] }] }],
      },
    ],
  };
  const revision = await send(deckPath, {
    ...consent,
    selected: [body, columns],
    instructions: "Change only the first title",
  });
  const revised = (await revision.json()) as unknown[];
  expect(revised).toEqual([{ ...body, title: "An edited title" }, columns]);
  const prompt = transport.mock.calls[1]![0].contents;
  expect(prompt).not.toContain(body.speakerNotes);
  expect(prompt).not.toContain(columns.speakerNotes);
  const path = "/api/v1/slides/" + deck.id;
  const saved = {
    ...deck,
    sections: deck.sections.map((section, i) => ({ ...section, slides: [revised[i]] })),
  };
  expect((await send(path, saved, "PUT")).status).toBe(200);
  const pptx = await JSZip.loadAsync(
    await (
      await app.request(path + "/export.pptx", { headers: { host: "127.0.0.1:3000" } })
    ).arrayBuffer(),
  );
  for (const [i, slide] of [body, columns].entries()) {
    const notes = await pptx.file(`ppt/notesSlides/notesSlide${i + 1}.xml`)!.async("string");
    expect(notes).toContain(slide.speakerNotes);
  }
  expect(transport).toHaveBeenCalledTimes(2);
});

it("requires both column headings, retries an answer without them and keeps them on revision", async () => {
  const revised = { ...comparison, id: 1, refs: [1] };
  const transport = vi
    .fn<GeminiSlideTransport>()
    .mockResolvedValueOnce(
      JSON.stringify({ slides: [contentSlide, { ...comparison, rightHeading: undefined }] }),
    )
    .mockResolvedValueOnce(JSON.stringify({ slides: [contentSlide, comparison] }))
    .mockResolvedValueOnce(
      JSON.stringify({
        slides: [
          {
            ...revised,
            title: "Eviction choices",
            leftHeading: undefined,
            rightHeading: undefined,
          },
        ],
      }),
    )
    .mockResolvedValueOnce(JSON.stringify({ slides: [{ ...revised, rightHeading: "Rule" }] }));
  const { config, send } = setup(undefined, true, transport);
  const input = { ...consent, config, acceptPartial: false };
  const failed = await send(deckPath, input);
  expect(failed.status).toBe(502);
  expect(await failed.text()).toContain("without column headings");
  const deck = SlideDeckSchema.parse(await (await send(deckPath, input)).json());
  const slide = deck.sections[1]!.slides[0]!;
  const headings = { leftColumn: { heading: "Capacity" }, rightColumn: { heading: "Policy" } };
  expect(slide).toMatchObject({ layout: "twoColumn", ...headings });
  const revise = async (instructions: string) =>
    (await send(deckPath, { ...consent, selected: [slide], instructions })).json();
  expect(await revise("Change the title")).toMatchObject([
    { title: "Eviction choices", ...headings },
  ]);
  expect(await revise("Rename the right column")).toMatchObject([
    { leftColumn: headings.leftColumn, rightColumn: { heading: "Rule" } },
  ]);
  expect(transport.mock.calls[0]![0].systemInstruction).toContain("The slides contain text only.");
});

it("rejects bad references, incomplete revisions and duplicate IDs without changing the saved deck", async () => {
  const transport = vi
    .fn<GeminiSlideTransport>()
    .mockResolvedValueOnce(JSON.stringify({ slides: [contentSlide] }))
    .mockResolvedValueOnce(JSON.stringify({ slides: [{ ...contentSlide, refs: [3] }, comparison] }))
    .mockResolvedValueOnce(JSON.stringify({ slides: [contentSlide, comparison] }))
    .mockResolvedValueOnce(JSON.stringify({ slides: [contentSlide] }))
    .mockResolvedValueOnce(JSON.stringify({ slides: [contentSlide, contentSlide] }))
    .mockResolvedValueOnce(
      JSON.stringify({ slides: [contentSlide, { ...comparison, refs: [1] }] }),
    );
  const { config, send, app } = setup(undefined, true, transport);
  const input = { ...consent, config, acceptPartial: false };
  expect(await (await send(deckPath, input)).text()).toContain("1 slide instead of 2");
  expect((await send(deckPath, input)).status).toBe(502);
  const deck = SlideDeckSchema.parse(await (await send(deckPath, input)).json());
  const path = "/api/v1/slides/" + deck.id;
  await send(path, deck, "PUT");
  const selected = deck.sections.flatMap((section) => section.slides);
  for (let i = 0; i < 3; i++)
    expect((await send(deckPath, { ...consent, selected, instructions: "Clarify" })).status).toBe(
      502,
    );
  expect(await (await app.request(path, { headers: { host: "127.0.0.1:3000" } })).json()).toEqual(
    deck,
  );
});

it("preserves the entire long source in order and reuses earlier batches after invalid JSON", async () => {
  const received: string[][] = [];
  const transport = vi.fn<GeminiSlideTransport>(async ({ contents }) => {
    const { evidence, batch } = JSON.parse(contents);
    received.push(evidence.map((item: { text: string }) => item.text));
    if (received.length === 2) return "{";
    return JSON.stringify({ slides: [{ ...contentSlide, section: "Part " + batch }] });
  });
  const { config, send } = setup(undefined, true, transport);
  const bytes = buildSimpleDocx(
    Array.from(
      { length: 80 },
      (_, i) => (i === 40 ? "Chapter 2 " : "") + String(i) + " " + first.repeat(60),
    ),
  );
  const source = extractNativeDocxDocument({ fileName: "length.docx", content: bytes });
  asTestOwner(local, () => local.persistSourceImport(source, bytes, () => {}));
  const input = {
    ...consent,
    config: { ...config, sourceReferences: [{ documentId: source.id }] },
    acceptPartial: true,
  };
  expect((await send(deckPath, input)).status).toBe(502);
  expect((await send(deckPath, input)).status).toBe(200);
  expect(received).toHaveLength(3);
  expect(received[1]).toEqual(received[2]);
  expect(received.slice(0, 2).flat()).toEqual(source.segments.map((seg) => seg.text));
  expect(received[1]?.[0]).toContain("Chapter 2");
});

it("skips confirmation for advisory warnings and enforces the 429 cooldown", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ error: { status: "RESOURCE_EXHAUSTED", message: "private" } }, { status: 429 }),
  );
  vi.stubGlobal("fetch", fetcher);
  const { config, send } = setup(
    undefined,
    true,
    createFreeTierGeminiSlideTransport("fake-test-key"),
  );
  const bytes = buildSimplePptx({ includeSpeakerNotes: true });
  const doc = extractNativePptxDocument({ fileName: "partial.pptx", content: bytes });
  const source = {
    ...doc,
    status: "partial" as const,
    warnings: [...doc.warnings, { code: "OTHER_LIMITATION" as const, message: "Skipped content" }],
  };
  asTestOwner(local, () => local.persistSourceImport(source, bytes, () => {}));
  const input = {
    ...consent,
    config: { ...config, sourceReferences: [{ documentId: source.id }] },
    acceptPartial: false,
  };
  expect((await send(deckPath, input)).status).toBe(429);
  for (let i = 0; i < 2; i++)
    expect((await send(deckPath, { ...input, acceptPartial: true })).status).toBe(429);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0]?.[1]?.body)).not.toContain("Private speaker note");
});

const funded = { mode: "funded", sendExtractedText: true, acceptPartial: false };

it("refuses an entire multi-batch deck or revision before the first funded dispatch", async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  const { config, send } = setup(undefined, false, paidTransport());
  const bytes = buildSimpleDocx(Array.from({ length: 80 }, (_, i) => i + " " + first.repeat(60)));
  const source = extractNativeDocxDocument({ fileName: "batches.docx", content: bytes });
  asTestOwner(local, () => local.persistSourceImport(source, bytes, () => {}));
  const sourceReferences = source.segments.map(({ id }) => ({
    documentId: source.id,
    segmentId: id,
  }));
  const response = await send(deckPath, { ...funded, config: { ...config, sourceReferences } });
  expect(response.status).toBe(503);
  expect(await response.text()).toContain("complete selection");
  const selected = [0, 40].map((start) => ({
    id: crypto.randomUUID(),
    layout: "title",
    title: "Lesson",
    sourceReferences: sourceReferences.slice(start, start + 40),
  }));
  expect(
    (
      await send(deckPath, {
        mode: "funded",
        sendExtractedText: true,
        selected,
        instructions: "Clarify",
      })
    ).status,
  ).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
  expect(slideUsage()).toHaveLength(0);
});

it("retains the single funded attempt on invalid output and refuses a retry", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(providerResponse({ slides: [contentSlide] }));
  vi.stubGlobal("fetch", fetcher);
  const { config, send } = setup(undefined, false, paidTransport());
  expect((await send(deckPath, { ...funded, config })).status).toBe(502);
  const retry = await send(deckPath, { ...funded, config });
  expect(retry.status).toBe(503);
  expect(await retry.text()).toContain("one attempt");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(slideUsage()).toMatchObject([{ accountingState: "measured" }]);
});

it("plans and writes visuals with explicit Gemini consent and preserves them during rewriting", async () => {
  const diagram = {
    structure: "process",
    labels: ["cache", "retrieval"],
    links: [{ from: 0, to: 1 }],
  };
  const transport = vi
    .fn<GeminiSlideTransport>()
    .mockResolvedValueOnce(
      JSON.stringify({
        sections: [
          {
            title: "Caching",
            slides: [
              {
                title: "Reading",
                layout: "titleAndContent",
                summary: "Follow the stored values",
                refs: [1],
                visual: { kind: "diagram", description: "Retrieving values" },
              },
            ],
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        slides: [{ id: 1, points: [first], notes: "Discuss storage", refs: [1], visual: diagram }],
      }),
    )
    .mockResolvedValueOnce(JSON.stringify({ slides: [contentSlide] }))
    .mockResolvedValueOnce(JSON.stringify({ slides: [{ ...comparison, id: 1, refs: [1] }] }));
  const { send, config } = setup(undefined, true, transport);
  const path = "/api/v1/slides/generate-outline";
  const selected = { ...config, targetSlideCount: 1 };
  expect((await send(path, { config: selected, mode: "free-tier" })).status).toBe(400);
  expect(transport).not.toHaveBeenCalled();
  const outline = SlideOutlineSchema.parse(
    await (await send(path, { config: selected, ...consent })).json(),
  );
  expect(outline.sections[0]!.slides[0]!.visualSuggestion?.kind).toBe("diagram");
  const deck = SlideDeckSchema.parse(
    await (
      await send(deckPath, {
        outline,
        sourceReferences: config.sourceReferences,
        theme: "academic-clean",
        ...consent,
      })
    ).json(),
  );
  const slide = deck.sections[0]!.slides[0]!;
  expect(slide).toMatchObject({ visual: diagram });
  slide.boxes = {
    title: { x: 42, y: 25, width: 540, height: 80 },
    visual: { x: 135, y: 180, width: 640, height: 270 },
  };
  const revise = (instructions: string) =>
    send(deckPath, { ...consent, selected: [slide], instructions });
  expect(await (await revise("Clarify")).json()).toMatchObject([
    { visual: diagram, boxes: slide.boxes, sourceReferences: slide.sourceReferences },
  ]);
  expect((await revise("Compare")).status).toBe(502);
});

it("charges only one funded request per action, sizes it and withholds the default file title", async () => {
  const transport = vi.fn<GeminiSlideTransport>(async ({ contents }) =>
    JSON.stringify(
      JSON.parse(contents).slides
        ? { slides: [{ id: 1, points: [first], notes: "Discuss", refs: [1] }] }
        : {
            sections: [
              {
                title: "Caching",
                slides: [
                  {
                    layout: "titleAndContent",
                    title: "Choice",
                    summary: "Choose an entry",
                    refs: [1],
                    visual: { kind: "table", description: "Compare" },
                  },
                ],
              },
            ],
          },
    ),
  );
  const { send, config, source } = setup(undefined, false, transport);
  const title = source.fileName.replace(/\.docx$/, "");
  const auth = { mode: "funded", sendExtractedText: true };
  const path = "/api/v1/slides/generate-outline";
  const outline = SlideOutlineSchema.parse(
    await (await send(path, { ...auth, config: { ...config, title, targetSlideCount: 1 } })).json(),
  );
  outline.sections[0]!.title = title;
  outline.sections[0]!.slides[0]!.title = title;
  const body = {
    ...auth,
    outline,
    sourceReferences: config.sourceReferences,
    theme: "academic-clean",
  };
  const deck = SlideDeckSchema.parse(await (await send(deckPath, body)).json());
  expect(deck.title).toBe(title);
  expect(deck.sections[0]!.slides[0]).not.toHaveProperty("visual");
  expect.soft(transport).toHaveBeenCalledTimes(2);
  for (const [payload] of transport.mock.calls) {
    expect.soft(payload).toMatchObject({ operation: "deck", slideCount: 1, batchCount: 1 });
    expect.soft(payload.contents).not.toContain(title);
  }
  transport.mockClear();
  await send(deckPath, { ...body, otherSlides: ["Other"] });
  await send(path, { ...auth, config: { ...config, title, targetSlideCount: 40 } });
  expect(transport).not.toHaveBeenCalled();
});

it("neutralizes cleaned filenames for any selected source without replacing a lecturer title", async () => {
  const transport = vi.fn<GeminiSlideTransport>(async ({ contents }) =>
    JSON.stringify(
      JSON.parse(contents).slides
        ? { slides: [{ id: 1, points: [first], notes: "Discuss", refs: [1] }] }
        : {
            sections: [
              {
                title: "Choice",
                slides: [
                  {
                    layout: "titleAndContent",
                    title: "Choice",
                    summary: "Choose an entry",
                    refs: [1],
                  },
                ],
              },
            ],
          },
    ),
  );
  const { send, config } = setup(undefined, false, transport);
  const bytes = buildSimpleDocx(["More cache examples for students."]);
  const source = extractNativeDocxDocument({
    fileName: "Private_Second-Lesson.docx",
    content: bytes,
  });
  asTestOwner(local, () => local.persistSourceImport(source, bytes, () => {}));
  const sourceReferences = [...config.sourceReferences, { documentId: source.id }];
  const auth = { mode: "funded", sendExtractedText: true };
  for (const title of [
    "SYNTHETIC_cache—Lesson (2)",
    "private Second lesson",
    "Private.Second-Lesson.DOCX (12)",
    "New lecturer topic",
  ]) {
    transport.mockClear();
    const outline = SlideOutlineSchema.parse(
      await (
        await send("/api/v1/slides/generate-outline", {
          ...auth,
          config: { ...config, title, sourceReferences, targetSlideCount: 1 },
        })
      ).json(),
    );
    outline.sections[0]!.title = "Private Second Lesson (2)";
    outline.sections[0]!.slides[0]!.title = title;
    const result = SlideDeckSchema.parse(
      await (
        await send(deckPath, { ...auth, outline, sourceReferences, theme: "academic-clean" })
      ).json(),
    );
    expect(result.title).toBe(title);
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [payload] of transport.mock.calls) {
      expect.soft(payload.contents).not.toMatch(/private|synthetic/i);
      expect
        .soft(JSON.parse(payload.contents).title)
        .toBe(title.startsWith("New") ? title : "Slide deck");
    }
  }
});

it("cleans file-derived evidence labels and neighbouring slide titles but preserves numbered sources", () => {
  const clean = providerTitles(["Example_Chapter2.pdf", "CS1234-SecondTopic-v2.pptx"]);
  const input = {
    evidence: [
      { source: 1, section: "Example Chapter 2 (3)" },
      { source: "Second topic", section: "Introduction" },
    ],
    otherSlides: ["Example-Chapter2.pdf", "Notes on chapter 2"],
  };
  expect(JSON.parse(JSON.stringify(input, clean))).toEqual({
    evidence: [
      { source: 1, section: "Slide deck" },
      { source: "Slide deck", section: "Introduction" },
    ],
    otherSlides: ["Slide deck", "Notes on chapter 2"],
  });
});
