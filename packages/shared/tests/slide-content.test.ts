import { describe, expect, it } from "vitest";
import {
  PortableContentSchema,
  SectionDividerSlideSchema,
  SlideAspectRatioSchema,
  SlideColumnSchema,
  SlideContentBlockSchema,
  SlideContentSchema,
  SlideLayoutKindSchema,
  SlideListItemSchema,
  SlideOrderedListBlockSchema,
  SlideParagraphBlockSchema,
  SlideSchema,
  SlideThemeIdSchema,
  SlideUnorderedListBlockSchema,
  TitleAndContentSlideSchema,
  TitleSlideSchema,
  TwoColumnSlideSchema,
  type SlideContent,
  type TitleAndContentSlide,
  type TwoColumnSlide,
} from "../src/index.js";
import {
  SLIDE_FIXTURE_IDS,
  scenarioAMinimalDeckFixture,
  scenarioDTitleAndContentSlideFixture,
  scenarioERichContentFixture,
  scenarioFAllLayoutsDeckFixture,
  scenarioLCompatibilityDeckFixture,
} from "./fixtures/slides/index.js";

describe("SlideAspectRatioSchema and SlideThemeIdSchema", () => {
  it("accepts only literal 16:9 aspect ratio and the four semantic theme identifiers", () => {
    expect(SlideAspectRatioSchema.safeParse("16:9").success).toBe(true);
    for (const badRatio of ["4:3", "16:10", "widescreen", 16 / 9, "", null, undefined]) {
      expect(SlideAspectRatioSchema.safeParse(badRatio).success).toBe(false);
    }

    expect(SlideThemeIdSchema.options).toEqual([
      "academic-clean",
      "slate-minimal",
      "warm-editorial",
      "deep-navy",
    ]);
    for (const theme of SlideThemeIdSchema.options) {
      expect(SlideThemeIdSchema.safeParse(theme).success).toBe(true);
    }
    for (const badTheme of ["ACADEMIC-CLEAN", "dark", "custom", "#003366", "", null]) {
      expect(SlideThemeIdSchema.safeParse(badTheme).success).toBe(false);
    }
  });
});

describe("SlideContent contracts and PortableContent strict-subset behavior", () => {
  it("accepts rich interleaved paragraphs, unordered/ordered lists, marks, separators, Unicode, literal markup, and long prose", () => {
    const longText = "Educational slide prose ".repeat(250).trim();
    const validContents: SlideContent[] = [
      scenarioERichContentFixture,
      (scenarioLCompatibilityDeckFixture.sections[0]!.slides[0] as TitleAndContentSlide).body,
      (scenarioLCompatibilityDeckFixture.sections[0]!.slides[1] as TitleAndContentSlide).body,
      {
        blocks: [
          {
            type: "paragraph",
            inlines: [
              { type: "text", text: "   " }, // valid separator alongside meaningful text
              { type: "text", text: longText, marks: ["bold", "italic"] },
            ],
          },
        ],
      },
    ];

    for (const content of validContents) {
      const slideParsed = SlideContentSchema.safeParse(content);
      expect(slideParsed.success).toBe(true);
      if (slideParsed.success) {
        expect(slideParsed.data).toStrictEqual(content);
      }

      // Every valid SlideContent must also be structurally valid under accepted PortableContentSchema
      const portableParsed = PortableContentSchema.safeParse(content);
      expect(portableParsed.success).toBe(true);
    }
  });

  it("rejects empty/whitespace content, duplicate/empty marks, math nodes, nested lists, raw HTML/media/table blocks, and unknown fields", () => {
    // Empty blocks / paragraphs / lists
    expect(SlideContentSchema.safeParse({ blocks: [] }).success).toBe(false);
    expect(SlideParagraphBlockSchema.safeParse({ type: "paragraph", inlines: [] }).success).toBe(
      false,
    );
    expect(
      SlideParagraphBlockSchema.safeParse({
        type: "paragraph",
        inlines: [{ type: "text", text: "   \t\n  " }],
      }).success,
    ).toBe(false);
    expect(
      SlideListItemSchema.safeParse({
        inlines: [{ type: "text", text: "   " }],
      }).success,
    ).toBe(false);
    expect(
      SlideUnorderedListBlockSchema.safeParse({ type: "unorderedList", items: [] }).success,
    ).toBe(false);
    expect(SlideOrderedListBlockSchema.safeParse({ type: "orderedList", items: [] }).success).toBe(
      false,
    );

    // Duplicate and empty marks rejected via reused TextInlineNodeSchema
    expect(
      SlideParagraphBlockSchema.safeParse({
        type: "paragraph",
        inlines: [{ type: "text", text: "Hello", marks: ["bold", "bold"] }],
      }).success,
    ).toBe(false);
    expect(
      SlideParagraphBlockSchema.safeParse({
        type: "paragraph",
        inlines: [{ type: "text", text: "Hello", marks: [] }],
      }).success,
    ).toBe(false);

    // Unsupported structured constructs explicitly rejected (no silent stripping)
    const unsupportedBlocks = [
      // inlineMath inside paragraph
      {
        type: "paragraph",
        inlines: [{ type: "inlineMath", latex: "x^2 + 1" }],
      },
      // blockMath block
      {
        type: "blockMath",
        latex: "\\sum_{i=1}^{n} i",
      },
      // nested list inside list item
      {
        type: "unorderedList",
        items: [
          {
            inlines: [{ type: "text", text: "Parent" }],
            children: [{ inlines: [{ type: "text", text: "Nested" }] }],
          },
        ],
      },
      // raw HTML / image / table / chart / codeBlock / link / coordinates
      { type: "html", html: "<p>raw</p>" },
      { type: "image", src: "diagram.png" },
      { type: "table", rows: [] },
      { type: "chart", series: [] },
      { type: "codeBlock", code: "const x = 1;" },
      { type: "orderedList", start: 2, items: [{ inlines: [{ type: "text", text: "Step" }] }] },
      {
        type: "paragraph",
        inlines: [{ type: "text", text: "Styled", color: "#003366" }],
      },
      {
        type: "paragraph",
        x: 0.5,
        inlines: [{ type: "text", text: "Positioned" }],
      },
    ];

    for (const badBlock of unsupportedBlocks) {
      expect(SlideContentBlockSchema.safeParse(badBlock).success).toBe(false);
      expect(SlideContentSchema.safeParse({ blocks: [badBlock] }).success).toBe(false);
    }

    // Verify blockMath / inlineMath IS accepted by PortableContentSchema but rejected by SlideContentSchema
    const mathPortable = { blocks: [{ type: "blockMath", latex: "E = mc^2" }] };
    expect(PortableContentSchema.safeParse(mathPortable).success).toBe(true);
    expect(SlideContentSchema.safeParse(mathPortable).success).toBe(false);
  });
});

describe("Semantic slide layouts and SlideSchema discriminated union", () => {
  const titleSlide = scenarioFAllLayoutsDeckFixture.sections[0]!.slides[0]!;
  const contentSlide = scenarioDTitleAndContentSlideFixture;
  const dividerSlide = scenarioFAllLayoutsDeckFixture.sections[1]!.slides[0]!;
  const twoColSlide = scenarioFAllLayoutsDeckFixture.sections[1]!.slides[1] as TwoColumnSlide;

  it("accepts all four semantic layouts individually and via SlideSchema, preserving multiline notes and optional headings", () => {
    expect(SlideLayoutKindSchema.options).toEqual([
      "title",
      "sectionDivider",
      "titleAndContent",
      "twoColumn",
      "callout",
    ]);

    expect(TitleSlideSchema.safeParse(titleSlide).success).toBe(true);
    expect(SectionDividerSlideSchema.safeParse(dividerSlide).success).toBe(true);
    expect(TitleAndContentSlideSchema.safeParse(contentSlide).success).toBe(true);
    expect(TwoColumnSlideSchema.safeParse(twoColSlide).success).toBe(true);

    for (const slide of [titleSlide, dividerSlide, contentSlide, twoColSlide]) {
      const parsed = SlideSchema.safeParse(slide);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toStrictEqual(slide);
      }
    }

    // Two-column slide without optional column headings is valid
    const noHeadingTwoCol: TwoColumnSlide = {
      ...twoColSlide,
      leftColumn: { content: twoColSlide.leftColumn.content },
      rightColumn: { content: twoColSlide.rightColumn.content },
    };
    expect(TwoColumnSlideSchema.safeParse(noHeadingTwoCol).success).toBe(true);
    expect(
      SlideColumnSchema.safeParse({ heading: "   ", content: twoColSlide.leftColumn.content })
        .success,
    ).toBe(false);
  });

  it("rejects incompatible layout fields, missing required fields, own-ID outlineSlideId collision, omitted sourceReferences, and geometry", () => {
    // Title slide with body rejected
    expect(
      TitleSlideSchema.safeParse({
        ...titleSlide,
        body: contentSlide.body,
      }).success,
    ).toBe(false);

    // Section divider with columns rejected
    expect(
      SectionDividerSlideSchema.safeParse({
        ...dividerSlide,
        leftColumn: twoColSlide.leftColumn,
      }).success,
    ).toBe(false);

    // titleAndContent missing body or carrying column fields rejected
    const { body: _omitBody, ...noBody } = contentSlide;
    expect(TitleAndContentSlideSchema.safeParse(noBody).success).toBe(false);
    expect(
      TitleAndContentSlideSchema.safeParse({
        ...contentSlide,
        leftColumn: twoColSlide.leftColumn,
      }).success,
    ).toBe(false);

    // twoColumn missing rightColumn or carrying body rejected
    const { rightColumn: _omitRight, ...noRight } = twoColSlide;
    expect(TwoColumnSlideSchema.safeParse(noRight).success).toBe(false);
    expect(
      TwoColumnSlideSchema.safeParse({
        ...twoColSlide,
        body: contentSlide.body,
      }).success,
    ).toBe(false);

    // Standalone self-association collision (case-variant UUID) rejected on every layout and union
    for (const slide of [titleSlide, dividerSlide, contentSlide, twoColSlide]) {
      const upperSelfId = slide.id.toUpperCase();
      expect(upperSelfId).not.toBe(slide.id);
      const selfColliding = { ...slide, outlineSlideId: upperSelfId };
      const parsed = SlideSchema.safeParse(selfColliding);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.some((i) => i.path.join(".") === "outlineSlideId")).toBe(true);
      }
    }

    // Empty subtitle / empty speakerNotes / missing sourceReferences / geometry fields rejected
    expect(TitleSlideSchema.safeParse({ ...titleSlide, subtitle: "   " }).success).toBe(false);
    expect(TitleSlideSchema.safeParse({ ...titleSlide, speakerNotes: "\t\n" }).success).toBe(false);
    const { sourceReferences: _omitSrc, ...noSrc } = titleSlide;
    expect(TitleSlideSchema.safeParse(noSrc).success).toBe(false);
    expect(TitleSlideSchema.safeParse({ ...titleSlide, sourceReferences: undefined }).success).toBe(
      false,
    );
    expect(TitleSlideSchema.safeParse({ ...titleSlide, x: 1, y: 1, fontSize: 24 }).success).toBe(
      false,
    );

    // Unknown layout discriminator rejected
    expect(
      SlideSchema.safeParse({
        ...scenarioAMinimalDeckFixture.sections[0]!.slides[0]!,
        layout: "threeColumn",
      }).success,
    ).toBe(false);
  });

  it("handles malformed JSON-compatible payloads cleanly without throwing", () => {
    const malformedPayloads = [
      null,
      undefined,
      "slide",
      42,
      [],
      {},
      { layout: "title", id: 123, title: null, sourceReferences: "bad" },
      {
        layout: "titleAndContent",
        id: SLIDE_FIXTURE_IDS.scenarioD.slideId,
        body: { blocks: [null] },
      },
      { layout: "twoColumn", leftColumn: null, rightColumn: {} },
    ];
    for (const payload of malformedPayloads) {
      expect(() => SlideContentSchema.safeParse(payload)).not.toThrow();
      expect(SlideContentSchema.safeParse(payload).success).toBe(false);
      expect(() => SlideSchema.safeParse(payload)).not.toThrow();
      expect(SlideSchema.safeParse(payload).success).toBe(false);
    }
  });
});
