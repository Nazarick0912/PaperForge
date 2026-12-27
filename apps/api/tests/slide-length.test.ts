import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_DECK_SLIDES,
  MAX_SLIDES_PER_REQUEST,
  SlideDeckSchema,
  type SourceDocument,
} from "@paperforge/shared";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import {
  createCompatibleSlideGeneration,
  createGeminiSlideGeneration,
} from "../src/modules/slides/compatible-generation.js";
import { createGeminiDeckGenerator } from "../src/modules/slides/gemini-deck.js";
import { shareSlides } from "../src/modules/slides/compatible-outline.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import {
  slideOutputTokens,
  type GeminiSlideTransport,
} from "../src/services/ai/gemini-slide-transport.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import type {
  StructuredModelClient,
  StructuredModelRequest,
} from "../src/services/ai/structured-model.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

function lecture(chapters: number, sentences = 40): SourceDocument {
  return {
    id: randomUUID(),
    fileName: "Course.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: Array.from({ length: chapters }, (_, chapter) =>
      [
        `Chapter ${chapter + 1}`,
        ...Array.from(
          { length: sentences },
          (_, i) => `Chapter ${chapter + 1} explains idea ${i + 1} with its own reason and limit.`,
        ),
      ].map((text) => ({
        id: randomUUID(),
        text,
        locator: { kind: "pdf-page" as const, pageNumber: chapter + 1 },
      })),
    ).flat(),
  };
}
const context = (...documents: SourceDocument[]) =>
  resolveInstructionalContext(
    documents.map((d) => ({ documentId: d.id })),
    {
      get: (id) => ({ document: documents.find((d) => d.id === id)!, originalFileKey: null }),
    },
  );

interface Input {
  material: { id: number; opening: string }[];
  write: { sectionNumber: number; title: string; slides: number }[];
  evidence: { id: number; text: string }[];
  previousAnswer?: { sections: { slides: object[] }[] };
}
interface Call extends Input {
  name: string;
  rules: string;
}

let serial = 0;
const rows = (count: number, opens: boolean) =>
  Array.from({ length: count }, (_, i) => ({
    title: `Point ${(serial += 1)}`,
    summary: "One takeaway.",
    layout: opens && !i ? "title" : "titleAndContent",
    refs: [1],
  }));

/** A model that distributes the material across up to ten sections and writes what it is asked for. */
function setup(
  slidesPerSection: number,
  answer?: (call: Call) => object | undefined | Promise<object | undefined>,
) {
  const calls: Call[] = [];
  let active = 0;
  let most = 0;
  const generate = vi.fn(async (request: StructuredModelRequest) => {
    const input: Input = JSON.parse(request.userText);
    const call = { ...input, name: request.schemaName, rules: request.systemInstruction };
    calls.push(call);
    most = Math.max(most, (active += 1));
    await new Promise((resolve) => setTimeout(resolve, 1));
    const value =
      (await answer?.(call)) ??
      (call.name === "slide_plan"
        ? {
            sections: call.material.slice(0, 10).map(({ id }) => ({
              title: "Part " + id,
              focus: "Teach part " + id,
              material: call.material.filter((m) => (m.id - 1) % 10 === id - 1).map((m) => m.id),
              slides: slidesPerSection,
            })),
          }
        : {
            sections: call.write.map(({ sectionNumber, title, slides }, i) => ({
              sectionNumber,
              title,
              slides: rows(slides, call.rules.includes("supplied title") && !i),
            })),
          });
    active -= 1;
    return { text: JSON.stringify(value) };
  });
  const model: StructuredModelClient = { provider: "openai-compatible", modelId: "test", generate };
  return {
    calls,
    busiest: () => most,
    service: createSlideGeneration(createCompatibleSlideGeneration(model)),
  };
}
const plans = <T>({ sections }: { sections: { slides: T[] }[] }) =>
  sections.flatMap((section) => section.slides);
const request = (document: SourceDocument, targetSlideCount?: number) => ({
  config: { title: "Course", sourceReferences: [{ documentId: document.id }], targetSlideCount },
  instructionalSources: context(document),
});

it("lets the model choose the length of a short source in one request", async () => {
  const { service, calls } = setup(0, () => ({
    sections: [{ title: "Basics", slides: rows(7, true) }],
  }));
  const outline = await service.generateSlideOutline(request(lecture(1, 5)));
  expect(plans(outline)).toHaveLength(7);
  expect(outline.neededSlideCount).toBeUndefined();
  expect(calls.map((call) => call.name)).toEqual(["slide_outline"]);
  expect(calls[0]!.rules).toContain("up to 100 slides");
});

it("plans a long source in parts, each from its own material, without a limit notice", async () => {
  const document = lecture(12);
  const { service, calls, busiest } = setup(5);
  const outline = await service.generateSlideOutline(request(document));
  expect(plans(outline)).toHaveLength(51);
  expect(outline.neededSlideCount).toBeUndefined();
  expect(plans(outline).filter((row) => row.layout === "title")).toHaveLength(1);
  expect(plans(outline)[0]!.title).toBe("Course");
  const [plan, ...parts] = calls;
  expect(plan!.name).toBe("slide_plan");
  expect(busiest()).toBe(2);
  const texts = parts.flatMap((part) => part.evidence.map((passage) => passage.text));
  expect(new Set(texts).size).toBe(texts.length);
  const known = new Set(document.segments.map((segment) => segment.id));
  for (const { segmentId } of outline.sourceReferences) expect(known).toContain(segmentId);
});

it("stops at 100 slides and says how many the sources could fill", async () => {
  const { service } = setup(16);
  const outline = await service.generateSlideOutline(request(lecture(12)));
  expect(plans(outline)).toHaveLength(MAX_DECK_SLIDES);
  expect(outline.neededSlideCount).toBe(161);
});

it.each([25, 100])("plans exactly %i slides after a part is miscounted", async (count) => {
  let slips = 0;
  const { service, calls } = setup(4, (call) => {
    if (call.name !== "slide_outline" || slips) return;
    slips += 1;
    const wanted = call.write.map(({ slides }) => slides);
    wanted[0]! -= 1;
    return {
      sections: wanted.map((slides, i) => ({
        sectionNumber: call.write[i]!.sectionNumber,
        title: "Short",
        slides: rows(slides, !i),
      })),
    };
  });
  const outline = await service.generateSlideOutline(request(lecture(12), count));
  expect(plans(outline)).toHaveLength(count);
  const repairs = calls.filter((call) => call.previousAnswer);
  expect(repairs).toHaveLength(1);
  expect(repairs[0]!.rules).toMatch(/\d+ slides instead of \d+/);
});

const upTo = (document: SourceDocument, maxSlideCount: number) => {
  const { config, instructionalSources } = request(document);
  return { config: { ...config, maxSlideCount }, instructionalSources };
};

it("lets a short source stay below the slide limit", async () => {
  const { service, calls } = setup(0, () => ({
    sections: [{ title: "Basics", slides: rows(5, true) }],
  }));
  expect(plans(await service.generateSlideOutline(upTo(lecture(1, 5), 20)))).toHaveLength(5);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.rules).toContain("Never exceed 20 slides");
});

it.each([30])("plans a long source in parts within a limit of %i slides", async (limit) => {
  const { service, calls } = setup(16);
  const outline = await service.generateSlideOutline(upTo(lecture(12), limit));
  expect(calls.some((call) => call.name === "slide_plan")).toBe(true);
  expect(plans(outline)).toHaveLength(limit);

  // The same source needs fewer slides than this limit, so it is not padded.
  const roomy = setup(3);
  const shorter = await roomy.service.generateSlideOutline(upTo(lecture(12), limit + 40));
  expect(plans(shorter)).toHaveLength(31);
});

it("sends an outline over the limit back, and fails if it never fits", async () => {
  let slides = 9;
  const { service, calls } = setup(0, () => ({
    sections: [{ title: "Basics", slides: rows(slides--, true) }],
  }));
  expect(plans(await service.generateSlideOutline(upTo(lecture(12), 8)))).toHaveLength(8);
  expect(calls).toHaveLength(2);
  expect(calls[1]!.rules).toContain("9 slides, over the limit of 8");

  slides = 30;
  await expect(service.generateSlideOutline(upTo(lecture(12), 8))).rejects.toMatchObject({
    code: "INVALID_OUTPUT",
  });
});

it("holds the mock and any other generator to the limit", async () => {
  const mock = createSlideGeneration();
  expect(plans(await mock.generateSlideOutline(upTo(lecture(3), 4)))).toHaveLength(4);
  expect(plans(await mock.generateSlideOutline(upTo(lecture(1, 5), 1)))).toHaveLength(1);

  const long = await mock.generateSlideOutline(request(lecture(3), 6));
  const careless = createSlideGeneration({ ...mock, generateSlideOutline: async () => long });
  const document = lecture(1);
  await expect(careless.generateSlideOutline(upTo(document, 5))).rejects.toMatchObject({
    code: "INVALID_OUTPUT",
  });
  await expect(
    mock.generateSlideOutline({
      ...upTo(document, 5),
      config: { ...upTo(document, 5).config, targetSlideCount: 5 },
    }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});

it("gives up after three answers with the wrong number of slides", async () => {
  const { service, calls } = setup(0, () => ({
    sections: [{ title: "Basics", slides: rows(9, true) }],
  }));
  await expect(service.generateSlideOutline(request(lecture(1, 5), 10))).rejects.toMatchObject({
    code: "INVALID_OUTPUT",
    message: "The AI server returned 9 slides instead of 10.",
  });
  expect(calls).toHaveLength(3);
});

it("repairs an oversized section before dispatching a long outline", async () => {
  const { service, calls } = setup(5, (call) => {
    if (call.name !== "slide_plan" || call.previousAnswer) return;
    return { sections: [{ title: "Course", focus: "Everything", slides: 100, material: [1] }] };
  });
  const outline = await service.generateSlideOutline(request(lecture(12), 100));
  expect(plans(outline)).toHaveLength(100);
  expect(calls.filter((call) => call.name === "slide_plan")).toHaveLength(2);
  for (const part of calls.filter((call) => call.write)) {
    expect(part.write.reduce((n, s) => n + s.slides, 0)).toBeLessThanOrEqual(21);
  }
});

it("reports omitted material even when the educator chooses a short outline", async () => {
  const { service } = setup(0, () => ({
    sections: [{ title: "Basics", slides: rows(8, true) }],
    neededSlideCount: 140,
  }));
  const outline = await service.generateSlideOutline(request(lecture(12), 8));
  expect(plans(outline)).toHaveLength(8);
  expect(outline.neededSlideCount).toBe(140);
});

it("plans only from the selected parts of a source", async () => {
  const document = lecture(12);
  const chosen = document.segments.filter((_, i) => i % 41 < 21);
  const { service, calls } = setup(4);
  const sourceReferences = chosen.map(({ id }) => ({ documentId: document.id, segmentId: id }));
  await service.generateSlideOutline({
    config: { title: "Course", sourceReferences, targetSlideCount: 40 },
    instructionalSources: resolveInstructionalContext(sourceReferences, {
      get: () => ({ document, originalFileKey: null }),
    }),
  });
  const sent = JSON.stringify(calls);
  expect(sent).toContain("idea 20 ");
  expect(sent).not.toContain("idea 21 ");
});

it.each([undefined, "Chapter 1"])(
  "asks once about unused material unless focused on %s",
  async (topicFocus) => {
    const { service, calls } = setup(0, (call) =>
      call.name === "slide_plan"
        ? {
            sections: [{ title: "Start", focus: "Intro", material: [1], slides: 3 }],
          }
        : undefined,
    );
    const input = request(lecture(30));
    const result = await service.generateSlideOutline({
      ...input,
      config: { ...input.config, topicFocus },
    });
    expect(plans(result)).toHaveLength(4);
    const attempts = calls.filter((call) => call.name === "slide_plan");
    expect(attempts).toHaveLength(topicFocus ? 1 : 2);
    if (!topicFocus) {
      expect(attempts[1]!.rules).toContain(
        attempts[0]!.material
          .slice(1)
          .map((m) => m.id)
          .join(", "),
      );
      expect(attempts[1]!.rules).toContain("administrative notes");
    }
  },
);

it("keeps the usable plan if the coverage correction is malformed", async () => {
  const { service, calls } = setup(0, (call) => {
    if (call.name !== "slide_plan") return;
    if (call.previousAnswer) return { sections: [] };
    return { sections: [{ title: "Start", focus: "Intro", material: [1], slides: 3 }] };
  });
  expect(plans(await service.generateSlideOutline(request(lecture(30))))).toHaveLength(4);
  expect(calls.filter((call) => call.name === "slide_plan")).toHaveLength(2);
});

it("keeps one teaching slide when every row repeats the cover", async () => {
  const { service } = setup(0, () => ({
    sections: [
      {
        title: "Examples",
        slides: rows(4, true).map((row, i) => ({ ...row, title: i ? "COURSE!" : "Welcome" })),
      },
    ],
  }));
  const outline = await service.generateSlideOutline(request(lecture(1, 5)));
  expect(plans(outline)).toMatchObject([{ title: "Course", layout: "titleAndContent" }]);
});

it.each([undefined])("keeps shared titles with different summaries (count %s)", async (target) => {
  const { service, calls } = setup(0, () => {
    const slides = rows(3, true);
    slides[1] = { ...slides[1]!, title: "Activity", summary: "Compare two inputs." };
    slides[2] = { ...slides[2]!, title: "ACTIVITY!", summary: "Measure one output." };
    return { sections: [{ title: "Examples", slides }] };
  });
  const outline = await service.generateSlideOutline(request(lecture(1, 5), target));
  expect(plans(outline).map(({ title }) => title)).toEqual(["Course", "Activity", "ACTIVITY!"]);
  expect(calls).toHaveLength(1);
});

it.each([undefined, 5])(
  "corrects repeated slides but keeps numbered examples (count %s)",
  async (target) => {
    const { service, calls } = setup(0, () => {
      const slides = rows(5, true);
      slides[1]!.title = "Worked example 1";
      slides[2]!.title = "Worked example 2";
      slides[3] = { ...slides[1]!, title: "WORKED   example 1!" };
      slides[4] = { ...slides[2]!, layout: "sectionDivider", summary: "ONE TAKEAWAY" };
      return { sections: [{ title: "Examples", slides }] };
    });
    const result = service.generateSlideOutline(request(lecture(1, 5), target));
    if (target)
      await expect(result).rejects.toMatchObject({
        code: "INVALID_OUTPUT",
        message: expect.stringMatching(/fewer distinct slides.*lower.*Automatic/i),
      });
    else
      expect(plans(await result).map((r) => r.title)).toEqual([
        "Course",
        "Worked example 1",
        "Worked example 2",
      ]);
    expect(calls).toHaveLength(3);
    expect(calls[1]!.previousAnswer).toBeDefined();
  },
);

it.each([31])(
  "finds repeated content across concurrently planned parts (count %s)",
  async (target) => {
    const { service, calls } = setup(3, (call) => {
      if (!call.write) return;
      const sections = call.write.map(({ title, sectionNumber, slides }, i) => ({
        title,
        sectionNumber,
        slides: rows(slides, !i && call.rules.includes("supplied title")),
      }));
      sections[0]!.slides[1]!.title = "Common point";
      return { sections };
    });
    const result = service.generateSlideOutline(request(lecture(12), target));
    await expect(result).rejects.toThrow(/fewer distinct slides/i);
    expect(calls.filter((c) => c.write && c.previousAnswer)).toHaveLength(2);
  },
);

it("keeps the opening and earlier teaching slide when the first part finishes last", async () => {
  let releaseFirstPart!: () => void;
  const firstPart = new Promise<void>((resolve) => {
    releaseFirstPart = resolve;
  });
  const { service, calls } = setup(3, async (call) => {
    if (!call.write) return;
    const opens = call.write[0]?.sectionNumber === 1;
    const sections = call.write.map(({ title, sectionNumber, slides }, i) => ({
      title,
      sectionNumber,
      slides: rows(slides, opens && !i),
    }));
    const [cover, teaching] = sections[0]!.slides;
    cover!.title = opens ? "Welcome" : "COURSE!";
    teaching!.title = opens ? "Common point" : "COMMON POINT!";
    if (opens) await firstPart;
    else setImmediate(releaseFirstPart);
    return { sections };
  });
  const outline = await service.generateSlideOutline(request(lecture(12)));
  const slides = plans(outline);
  expect(slides[0]).toMatchObject({ title: "Course", layout: "title" });
  expect(slides.filter((row) => /^course!?$/i.test(row.title))).toHaveLength(1);
  expect(slides.filter((row) => /^common point!?$/i.test(row.title))).toMatchObject([
    { title: "Common point" },
  ]);
  expect(calls.filter((call) => call.previousAnswer)).toHaveLength(2);
});

it("matches reversed sections to their numbered plan and objectives", async () => {
  const { service } = setup(0, (call) => {
    if (call.name === "slide_plan")
      return {
        sections: [1, 2, 3].map((n) => ({
          title: "Topic " + n,
          objectives: [n],
          focus: "Teach topic " + n,
          slides: 3,
          material: [n],
        })),
      };
    return {
      sections: call.write
        .map(({ sectionNumber, title, slides }, i) => ({
          sectionNumber,
          title,
          slides: rows(slides, !i && call.rules.includes("supplied title")).map((row, j) => ({
            ...row,
            title: title + " point " + j,
          })),
        }))
        .reverse(),
    };
  });
  const input = request(lecture(12), 25);
  const outline = await service.generateSlideOutline({
    ...input,
    config: { ...input.config, learningObjectives: ["One", "Two", "Three"] },
  });
  expect(outline.sections.map((s) => [s.title, s.learningObjectives, s.slides[1]!.title])).toEqual([
    ["Topic 1", ["One"], "Topic 1 point 1"],
    ["Topic 2", ["Two"], "Topic 2 point 1"],
    ["Topic 3", ["Three"], "Topic 3 point 1"],
  ]);
});

it("shares slides by need and keeps every section", () => {
  expect(shareSlides([1, 1, 98], 10)).toEqual([1, 1, 8]);
  expect(shareSlides([5, 5, 5], 9)).toEqual([3, 3, 3]);
  for (const slides of [24, 59, 99]) {
    const shares = shareSlides([7, 1, 13, 40, 2, 9], slides);
    expect(shares.reduce((sum, n) => sum + n, 0)).toBe(slides);
    expect(Math.min(...shares)).toBeGreaterThan(0);
  }
});

it("refuses a request over the slide limits and tells the writer about the other slides", async () => {
  const document = lecture(12);
  const { service, calls } = setup(4, (call) =>
    call.name === "slide_bodies"
      ? {
          slides: Array.from({ length: 2 }, (_, i) => ({
            id: i + 1,
            points: i ? ["First point", "Second point"] : ["Welcome"],
            notes: "Explain.",
            refs: [1],
          })),
        }
      : undefined,
  );
  const outline = await service.generateSlideOutline(request(document, 30));
  const write = (count: number, otherSlides?: string[]) => {
    const section = outline.sections[0]!;
    const slides = plans(outline).slice(0, count);
    return service.generateSlideDeck({
      outline: { ...outline, sections: [{ ...section, slides }] },
      otherSlides,
      theme: "academic-clean",
      instructionalSources: context(document),
    });
  };
  await expect(write(MAX_SLIDES_PER_REQUEST + 1)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(write(2, Array(99).fill("Another"))).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  calls.length = 0;
  const part = await write(2, ["Covered elsewhere"]);
  expect(part.sections[0]!.slides).toHaveLength(2);
  expect(calls[0]).toMatchObject({ otherSlides: ["Covered elsewhere"] });
});

/** The output tokens Gemini reserves for each request of one outline and one directly written deck. */
async function reserved(
  length: { targetSlideCount?: number; maxSlideCount?: number },
  freeTier = false,
) {
  const document = lecture(1, 5);
  const sources = { get: () => ({ document, originalFileKey: null }) };
  const transport = vi.fn<GeminiSlideTransport>(async ({ contents }) =>
    JSON.stringify(
      "batch" in JSON.parse(contents)
        ? {
            slides: [
              {
                id: 1,
                section: "Course",
                title: "One idea",
                layout: "titleAndContent",
                points: ["One takeaway."],
                refs: [1],
              },
            ],
          }
        : { sections: [{ title: "Basics", slides: rows(1, false) }] },
    ),
  );
  const { config, instructionalSources } = request(document);
  const sized = { ...config, ...length };
  await createSlideGeneration(
    createGeminiSlideGeneration(transport, sources, freeTier),
  ).generateSlideOutline({ config: sized, instructionalSources });
  await createGeminiDeckGenerator(transport, sources).generate(
    sized,
    true,
    new AbortController().signal,
  );
  expect(transport).toHaveBeenCalledTimes(2);
  return transport.mock.calls.map(([task]) => slideOutputTokens(task, 65_536));
}

it("reserves Gemini output for the slide limit instead of the full automatic allowance", async () => {
  const automatic = 24_576;
  const one = await reserved({ targetSlideCount: 1 });
  expect(one).toEqual([1408, 1408]);
  expect(await reserved({ maxSlideCount: 1 })).toEqual(one);
  expect(await reserved({ maxSlideCount: 1 }, true)).toEqual(one);
  expect(await reserved({})).toEqual([automatic, automatic]);
  // A funded outline stops at one writing batch, so a higher limit reserves no more than that.
  const batch = 1024 + 384 * MAX_SLIDES_PER_REQUEST;
  expect((await reserved({ maxSlideCount: 40 }))[0]).toBe(batch);
  // One request is sized for at most 60 slides, so the highest limit is still accepted.
  for (const tokens of await reserved({ maxSlideCount: MAX_DECK_SLIDES }, true))
    expect(tokens).toBeLessThan(automatic);
});

it("keeps a Gemini deck written from several batches within 100 slides", async () => {
  const document = lecture(8);
  for (const segment of document.segments) segment.text += " More detail.".repeat(70);
  const generate = vi.fn(async ({ contents }: { contents: string }) => {
    const { maxSlides, slideCount } = JSON.parse(contents);
    return JSON.stringify({
      slides: Array.from({ length: extra + (slideCount ?? maxSlides) }, (_, i) => ({
        id: i + 1,
        section: "Course",
        title: "Point " + (i + 1),
        layout: "titleAndContent",
        points: ["One takeaway."],
        refs: [1],
      })),
    });
  });
  let extra = 0;
  const sources = { get: () => ({ document, originalFileKey: null }) };
  const { signal } = new AbortController();
  const config = { title: "Course", sourceReferences: [{ documentId: document.id }] };
  const generator = createGeminiDeckGenerator(generate, sources);
  const deck = await generator.generate(config, true, signal);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(plans(deck)).toHaveLength(MAX_DECK_SLIDES);
  const short = lecture(2);
  const exact = createGeminiDeckGenerator(generate, {
    get: () => ({ document: short, originalFileKey: null }),
  });
  const full = await exact.generate(
    { ...config, sourceReferences: [{ documentId: short.id }], targetSlideCount: 100 },
    true,
    signal,
  );
  expect(plans(full)).toHaveLength(100);
  expect(generate).toHaveBeenCalledTimes(4);
  const capped = await generator.generate(
    { ...config, title: "Capped", maxSlideCount: 15 },
    true,
    signal,
  );
  expect(plans(capped)).toHaveLength(15);
  expect(generate).toHaveBeenCalledTimes(6);
  extra = 1;
  await expect(
    generator.generate({ ...config, title: "Other" }, true, signal),
  ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  await expect(
    generator.generate({ ...config, targetSlideCount: 101 }, true, signal),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});

describe("saved slide decks", () => {
  let root: string;
  let db: ReturnType<typeof openLocalPersistence>;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "paperforge-length-"));
    db = openLocalPersistence(root);
  });
  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  it.each([100, 130])("saves, reopens, edits and exports a %i-slide deck", async (count) => {
    const app = createApp(parseEnv({ NODE_ENV: "production" }), {
      auth: testAuth(db.repositories),
      slideDecks: db.repositories.slideDecks,
    });
    const document = lecture(4);
    asTestOwner(db, () => db.repositories.sources.save(document));
    const deck = SlideDeckSchema.parse({
      id: randomUUID(),
      title: "Course",
      aspectRatio: "16:9",
      theme: "academic-clean",
      sourceReferences: [],
      sections: [
        {
          id: randomUUID(),
          title: "All",
          sourceReferences: [],
          slides: Array.from({ length: count }, (_, i) => ({
            id: randomUUID(),
            title: "Slide " + (i + 1),
            layout: "sectionDivider",
            sourceReferences: [{ documentId: document.id, segmentId: document.segments[i]!.id }],
          })),
        },
      ],
    });
    const send = (body?: object) =>
      app.request("/api/v1/slides/" + deck.id, {
        method: body ? "PUT" : "GET",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "X-PaperForge-Intent": "slide-authoring",
          "Content-Type": "application/json",
        },
        body: body && JSON.stringify(body),
      });
    if (count > MAX_DECK_SLIDES) {
      expect((await send(deck)).status).toBe(422);
      // A deck saved before the limit took effect.
      asTestOwner(db, () => db.repositories.slideDecks.save(deck));
    } else {
      expect((await send(deck)).status).toBe(200);
    }
    expect(await (await send()).json()).toEqual(deck);
    const slides = deck.sections[0]!.slides;
    slides.push({ ...slides[0]!, id: randomUUID() });
    expect((await send(deck)).status).toBe(422);
    slides.pop();
    slides[99]!.title = "Edited";
    expect((await send(deck)).status).toBe(200);
    expect(await (await send()).json()).toEqual(deck);
    const file = await app.request("/api/v1/slides/" + deck.id + "/export.pptx", {
      headers: { host: "127.0.0.1:3000" },
    });
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    expect(zip.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(count);
    expect(await zip.file("ppt/slides/slide100.xml")!.async("text")).toContain("Edited");
  });
});

it("keeps visual suggestions local to the evidence of each outline part", async () => {
  const { service, calls } = setup(5, (call) =>
    call.name === "slide_outline"
      ? {
          sections: call.write.map(({ sectionNumber, title, slides }, i) => ({
            sectionNumber,
            title,
            slides: rows(slides, call.rules.includes("supplied title") && !i).map((row) => ({
              ...row,
              visual: { kind: "table", description: "Compare the chapter ideas" },
            })),
          })),
        }
      : undefined,
  );
  const outline = await service.generateSlideOutline(request(lecture(12)));
  expect(calls.filter((c) => c.name === "slide_outline").length).toBeGreaterThan(1);
  expect(plans(outline)[0]!.visualSuggestion).toBeUndefined();
  expect(
    plans(outline)
      .slice(1)
      .every((row) => row.visualSuggestion?.kind === "table"),
  ).toBe(true);
});
