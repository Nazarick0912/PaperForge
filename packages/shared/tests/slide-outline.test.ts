import { describe, expect, it } from "vitest";
import {
  SlideGenerationConfigSchema,
  SlideOutlineSchema,
  SlideOutlineSectionSchema,
  SlideOutlineSlideSchema,
  type SlideGenerationConfig,
  type SlideOutline,
} from "../src/index.js";
import { invalidSourceReferenceListExamples } from "./fixtures/assessments/index.js";
import {
  SLIDE_FIXTURE_IDS,
  minimalSlideGenerationConfigFixture,
  scenarioBOutlineFixture,
  validSlideGenerationConfigFixture,
} from "./fixtures/slides/index.js";
import { FIXTURE_IDS } from "./fixtures/source-documents/index.js";

describe("SlideGenerationConfigSchema", () => {
  it("accepts full and minimal configurations, preserves exact strings/order/optional presence, and accepts MAX_SAFE_INTEGER targetSlideCount", () => {
    for (const fixture of [
      validSlideGenerationConfigFixture,
      minimalSlideGenerationConfigFixture,
    ]) {
      const parsed = SlideGenerationConfigSchema.safeParse(fixture);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toStrictEqual(fixture);
      }
    }

    // Omitted preferredTheme is NOT silently defaulted
    const parsedMin = SlideGenerationConfigSchema.safeParse(minimalSlideGenerationConfigFixture);
    expect(parsedMin.success).toBe(true);
    if (parsedMin.success) {
      expect(Object.hasOwn(parsedMin.data, "preferredTheme")).toBe(false);
      expect(Object.hasOwn(parsedMin.data, "targetSlideCount")).toBe(false);
    }

    // Explicit undefined optional properties, duplicate learning objectives prose, and MAX_SAFE_INTEGER count accepted verbatim
    const boundaryConfig: SlideGenerationConfig = {
      title: "  Preserved Lecture Title  ",
      sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
      topicFocus: undefined,
      learningObjectives: ["Objective A", "Objective A"],
      targetSlideCount: Number.MAX_SAFE_INTEGER,
      preferredTheme: undefined,
    };
    const parsedBoundary = SlideGenerationConfigSchema.safeParse(boundaryConfig);
    expect(parsedBoundary.success).toBe(true);
    if (parsedBoundary.success) {
      expect(parsedBoundary.data.title).toBe("  Preserved Lecture Title  ");
      expect(parsedBoundary.data.learningObjectives).toEqual(["Objective A", "Objective A"]);
      expect(parsedBoundary.data.targetSlideCount).toBe(Number.MAX_SAFE_INTEGER);
      expect(Object.hasOwn(parsedBoundary.data, "topicFocus")).toBe(true);
      expect(parsedBoundary.data.topicFocus).toBeUndefined();
      expect(Object.hasOwn(parsedBoundary.data, "preferredTheme")).toBe(true);
      expect(parsedBoundary.data.preferredTheme).toBeUndefined();
    }
  });

  it("accepts a slide limit from 1 to 100 and never adds one", () => {
    const config = minimalSlideGenerationConfigFixture;
    expect(SlideGenerationConfigSchema.parse(config)).not.toHaveProperty("maxSlideCount");
    for (const maxSlideCount of [1, 24, 100])
      expect(SlideGenerationConfigSchema.parse({ ...config, maxSlideCount })).toStrictEqual({
        ...config,
        maxSlideCount,
      });
    for (const maxSlideCount of [0, -3, 1.5, 101, "12", null])
      expect(SlideGenerationConfigSchema.safeParse({ ...config, maxSlideCount }).success).toBe(
        false,
      );
  });

  it("rejects an exact count together with a limit", () => {
    const config = { ...minimalSlideGenerationConfigFixture, targetSlideCount: 8 };
    const both = SlideGenerationConfigSchema.safeParse({ ...config, maxSlideCount: 8 });
    expect(both.error?.issues).toMatchObject([
      {
        path: ["maxSlideCount"],
        message: "Choose either an exact slide count or a maximum, not both",
      },
    ]);
    // An unset field is not a choice.
    expect(
      SlideGenerationConfigSchema.safeParse({ ...config, maxSlideCount: undefined }).success,
    ).toBe(true);
  });

  it("rejects empty/duplicate sourceReferences, invalid counts/themes/objectives, and excluded operational/provider fields", () => {
    // Empty & duplicate sourceReferences
    const emptySrc = SlideGenerationConfigSchema.safeParse({
      ...minimalSlideGenerationConfigFixture,
      sourceReferences: [],
    });
    expect(emptySrc.success).toBe(false);
    if (!emptySrc.success) {
      expect(emptySrc.error.issues.some((i) => i.path.join(".") === "sourceReferences")).toBe(true);
    }

    expect(
      SlideGenerationConfigSchema.safeParse({
        ...minimalSlideGenerationConfigFixture,
        sourceReferences: invalidSourceReferenceListExamples.caseVariantDuplicateDocumentLevel,
      }).success,
    ).toBe(false);

    // Invalid counts
    for (const badCount of [0, -5, 2.5, Number.MAX_SAFE_INTEGER + 1, "5", null]) {
      expect(
        SlideGenerationConfigSchema.safeParse({
          ...minimalSlideGenerationConfigFixture,
          targetSlideCount: badCount,
        }).success,
      ).toBe(false);
    }

    // Invalid themes, blank titles/objectives, empty learningObjectives array
    expect(
      SlideGenerationConfigSchema.safeParse({
        ...minimalSlideGenerationConfigFixture,
        preferredTheme: "corporate-blue",
      }).success,
    ).toBe(false);
    expect(
      SlideGenerationConfigSchema.safeParse({
        ...minimalSlideGenerationConfigFixture,
        learningObjectives: [],
      }).success,
    ).toBe(false);
    expect(
      SlideGenerationConfigSchema.safeParse({
        ...minimalSlideGenerationConfigFixture,
        learningObjectives: ["   "],
      }).success,
    ).toBe(false);
    expect(
      SlideGenerationConfigSchema.safeParse({
        ...minimalSlideGenerationConfigFixture,
        title: "  \t ",
      }).success,
    ).toBe(false);

    // Excluded entity ID, provider, model, approval fields rejected
    for (const extra of [
      { id: SLIDE_FIXTURE_IDS.extra.extraOutlineId },
      { provider: "gemini" },
      { model: "gemini-2.5-flash" },
      { temperature: 0.3 },
      { approved: true },
    ]) {
      expect(
        SlideGenerationConfigSchema.safeParse({
          ...minimalSlideGenerationConfigFixture,
          ...extra,
        }).success,
      ).toBe(false);
    }
  });
});

describe("SlideOutlineSlideSchema, SlideOutlineSectionSchema, and SlideOutlineSchema", () => {
  it("accepts Scenario B outline (3 sections, 5 planned slides, 9 unique IDs) and preserves exact casing, order, and explicit undefined layout", () => {
    const parsed = SlideOutlineSchema.safeParse(scenarioBOutlineFixture);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toStrictEqual(scenarioBOutlineFixture);
      expect(parsed.data.sections).toHaveLength(3);
      const totalPlannedSlides = parsed.data.sections.reduce((n, s) => n + s.slides.length, 0);
      expect(totalPlannedSlides).toBe(5);
    }

    // Standalone planned slide with explicit undefined layout and empty sourceReferences
    const slideExplicitUndef = {
      id: SLIDE_FIXTURE_IDS.scenarioB.sec1Slide2Id.toUpperCase(),
      title: "Unconstrained Planned Slide",
      layout: undefined,
      sourceReferences: [],
    };
    const parsedSlide = SlideOutlineSlideSchema.safeParse(slideExplicitUndef);
    expect(parsedSlide.success).toBe(true);
    if (parsedSlide.success) {
      expect(parsedSlide.data.id).toBe(slideExplicitUndef.id);
      expect(Object.hasOwn(parsedSlide.data, "layout")).toBe(true);
      expect(parsedSlide.data.layout).toBeUndefined();
    }

    // Standalone section passes cleanly
    expect(SlideOutlineSectionSchema.safeParse(scenarioBOutlineFixture.sections[1]).success).toBe(
      true,
    );
  });

  it("rejects intra-section and cross-section case-variant owned ID collisions, empty arrays, missing sourceReferences, and excluded fields", () => {
    // Standalone section: section ID colliding with child planned slide ID (case-variant)
    const secCollision = structuredClone(scenarioBOutlineFixture.sections[0]!);
    const upperSecId = secCollision.id.toUpperCase();
    expect(upperSecId).not.toBe(secCollision.id);
    secCollision.slides[0]!.id = upperSecId;
    expect(SlideOutlineSectionSchema.safeParse(secCollision).success).toBe(false);

    // Outline root vs section ID collision
    const rootVsSec: SlideOutline = structuredClone(scenarioBOutlineFixture);
    const upperRoot = rootVsSec.id.toUpperCase();
    expect(upperRoot).not.toBe(rootVsSec.id);
    rootVsSec.sections[0]!.id = upperRoot;
    const resRootVsSec = SlideOutlineSchema.safeParse(rootVsSec);
    expect(resRootVsSec.success).toBe(false);
    if (!resRootVsSec.success) {
      expect(resRootVsSec.error.issues.some((i) => i.path.join(".") === "sections.0.id")).toBe(
        true,
      );
    }

    // Cross-section planned slide ID collision
    const crossSlide: SlideOutline = structuredClone(scenarioBOutlineFixture);
    const upperSlide1 = crossSlide.sections[0]!.slides[0]!.id.toUpperCase();
    expect(upperSlide1).not.toBe(crossSlide.sections[0]!.slides[0]!.id);
    crossSlide.sections[2]!.slides[0]!.id = upperSlide1;
    const resCrossSlide = SlideOutlineSchema.safeParse(crossSlide);
    expect(resCrossSlide.success).toBe(false);
    if (!resCrossSlide.success) {
      expect(
        resCrossSlide.error.issues.some((i) => i.path.join(".") === "sections.2.slides.0.id"),
      ).toBe(true);
    }

    // Empty sections, empty slides, omitted sourceReferences, embedded content, approval/count fields
    expect(SlideOutlineSchema.safeParse({ ...scenarioBOutlineFixture, sections: [] }).success).toBe(
      false,
    );
    expect(
      SlideOutlineSectionSchema.safeParse({
        ...scenarioBOutlineFixture.sections[0]!,
        slides: [],
      }).success,
    ).toBe(false);
    const { sourceReferences: _omitSrc, ...noSrcOutline } = scenarioBOutlineFixture;
    expect(SlideOutlineSchema.safeParse(noSrcOutline).success).toBe(false);

    for (const extra of [
      { slideCount: 5 },
      { sectionCount: 3 },
      { approved: true },
      { locked: false },
      { theme: "academic-clean" },
      { config: minimalSlideGenerationConfigFixture },
    ]) {
      expect(SlideOutlineSchema.safeParse({ ...scenarioBOutlineFixture, ...extra }).success).toBe(
        false,
      );
    }

    // Embedded body content in planned slide rejected
    expect(
      SlideOutlineSlideSchema.safeParse({
        ...scenarioBOutlineFixture.sections[0]!.slides[0]!,
        body: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Not allowed" }] }] },
      }).success,
    ).toBe(false);
  });

  it("handles malformed JSON-compatible payloads cleanly without throwing", () => {
    for (const payload of [
      null,
      undefined,
      "outline",
      123,
      [],
      {},
      { id: 1, title: "Bad", sourceReferences: [], sections: [null, { slides: "bad" }] },
    ]) {
      expect(() => SlideGenerationConfigSchema.safeParse(payload)).not.toThrow();
      expect(SlideGenerationConfigSchema.safeParse(payload).success).toBe(false);
      expect(() => SlideOutlineSchema.safeParse(payload)).not.toThrow();
      expect(SlideOutlineSchema.safeParse(payload).success).toBe(false);
    }
  });
});
