import { describe, expect, it } from "vitest";
import {
  SlideDeckSchema,
  SlideSectionSchema,
  sourceReferenceResolves,
  type SlideDeck,
  type SlideSection,
} from "../src/index.js";
import {
  SLIDE_FIXTURE_IDS,
  scenarioAMinimalDeckFixture,
  scenarioCConformingDeckFixture,
  scenarioFAllLayoutsDeckFixture,
  scenarioGSourcedDeckFixture,
  scenarioHIntentionallyEditedDeckFixture,
  scenarioLCompatibilityDeckFixture,
} from "./fixtures/slides/index.js";
import {
  readableDocxFixture,
  readablePdfFixture,
  readablePptxFixture,
} from "./fixtures/source-documents/index.js";

describe("SlideDeckSchema — positive synthetic scenarios A, C, F, G, H, L", () => {
  const positiveDecks: ReadonlyArray<readonly [string, SlideDeck, number, number]> = [
    ["Scenario A (minimal, 1 sec / 2 slides)", scenarioAMinimalDeckFixture, 1, 2],
    ["Scenario C (conforming generated, 3 secs / 5 slides)", scenarioCConformingDeckFixture, 3, 5],
    [
      "Scenario F (all 4 layouts & deep-navy, 2 secs / 4 slides)",
      scenarioFAllLayoutsDeckFixture,
      2,
      4,
    ],
    ["Scenario G (source-grounded, 1 sec / 2 slides)", scenarioGSourcedDeckFixture, 1, 2],
    [
      "Scenario H (intentionally edited, 3 secs / 5 slides)",
      scenarioHIntentionallyEditedDeckFixture,
      3,
      5,
    ],
    [
      "Scenario L (preview/PPTX compatibility, 1 sec / 2 slides)",
      scenarioLCompatibilityDeckFixture,
      1,
      2,
    ],
  ];

  it.each(positiveDecks)(
    "accepts %s verbatim with %d section(s) and %d slide(s)",
    (_label, fixture, expectedSections, expectedSlides) => {
      const parsed = SlideDeckSchema.safeParse(fixture);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toStrictEqual(fixture);
        expect(parsed.data.sections).toHaveLength(expectedSections);
        const actualSlides = parsed.data.sections.reduce((sum, s) => sum + s.slides.length, 0);
        expect(actualSlides).toBe(expectedSlides);
      }
    },
  );

  it("verifies Scenario G source references resolve against PF-02.2 snapshots including a locator-less segment", () => {
    expect(
      sourceReferenceResolves(scenarioGSourcedDeckFixture.sourceReferences[0]!, readablePdfFixture),
    ).toBe(true);
    expect(
      sourceReferenceResolves(
        scenarioGSourcedDeckFixture.sourceReferences[1]!,
        readableDocxFixture,
      ),
    ).toBe(true);
    expect(
      sourceReferenceResolves(
        scenarioGSourcedDeckFixture.sourceReferences[2]!,
        readablePptxFixture,
      ),
    ).toBe(true);

    // Slide 2 references readableDocxFixture.segments[2] which has NO locator
    const locatorlessSegment = readableDocxFixture.segments[2]!;
    expect(locatorlessSegment.locator).toBeUndefined();
    expect(
      sourceReferenceResolves(
        scenarioGSourcedDeckFixture.sections[0]!.slides[1]!.sourceReferences[0]!,
        readableDocxFixture,
      ),
    ).toBe(true);
  });

  it("accepts all four themes, partial/root-only outline associations, slide association inside an unassociated section, and sourceReference IDs outside owned scope", () => {
    for (const theme of [
      "academic-clean",
      "slate-minimal",
      "warm-editorial",
      "deep-navy",
    ] as const) {
      expect(SlideDeckSchema.safeParse({ ...scenarioAMinimalDeckFixture, theme }).success).toBe(
        true,
      );
    }

    // Root outlineId with zero descendant associations
    expect(
      SlideDeckSchema.safeParse({
        ...scenarioAMinimalDeckFixture,
        outlineId: SLIDE_FIXTURE_IDS.extra.extraOutlineId,
      }).success,
    ).toBe(true);

    // Slide with outlineSlideId inside a section that omits outlineSectionId (valid when deck.outlineId present)
    const partialDeck: SlideDeck = structuredClone(scenarioCConformingDeckFixture);
    delete partialDeck.sections[1]!.outlineSectionId;
    expect(SlideDeckSchema.safeParse(partialDeck).success).toBe(true);

    // Explicit undefined associations treated as unassigned and own-property presence preserved
    const explicitUndefDeck: SlideDeck = {
      ...structuredClone(scenarioAMinimalDeckFixture),
      outlineId: undefined,
      sections: [
        {
          ...structuredClone(scenarioAMinimalDeckFixture.sections[0]!),
          outlineSectionId: undefined,
          slides: [
            {
              ...structuredClone(scenarioAMinimalDeckFixture.sections[0]!.slides[0]!),
              outlineSlideId: undefined,
            },
          ],
        },
      ],
    };
    const parsedUndef = SlideDeckSchema.safeParse(explicitUndefDeck);
    expect(parsedUndef.success).toBe(true);
    if (parsedUndef.success) {
      expect(Object.hasOwn(parsedUndef.data, "outlineId")).toBe(true);
      expect(parsedUndef.data.outlineId).toBeUndefined();
      expect(Object.hasOwn(parsedUndef.data.sections[0]!, "outlineSectionId")).toBe(true);
      expect(parsedUndef.data.sections[0]!.outlineSectionId).toBeUndefined();
      expect(Object.hasOwn(parsedUndef.data.sections[0]!.slides[0]!, "outlineSlideId")).toBe(true);
      expect(parsedUndef.data.sections[0]!.slides[0]!.outlineSlideId).toBeUndefined();
    }

    // Deck starting directly with a twoColumn slide (no forced title slide placement rule)
    const twoColFirstDeck: SlideDeck = {
      ...structuredClone(scenarioFAllLayoutsDeckFixture),
      sections: [
        {
          ...structuredClone(scenarioFAllLayoutsDeckFixture.sections[1]!),
          slides: [structuredClone(scenarioFAllLayoutsDeckFixture.sections[1]!.slides[1]!)],
        },
      ],
    };
    expect(SlideDeckSchema.safeParse(twoColFirstDeck).success).toBe(true);
  });
});

describe("Standalone SlideSectionSchema and complete SlideDeckSchema identity & association integrity", () => {
  it("enforces standalone SlideSectionSchema locally knowable owned-ID and association rules", () => {
    const baseSec = structuredClone(scenarioCConformingDeckFixture.sections[1]!);
    expect(SlideSectionSchema.safeParse(baseSec).success).toBe(true);

    // 1. Section ID vs child slide ID (case-variant)
    const secVsSlide: SlideSection = structuredClone(baseSec);
    secVsSlide.slides[0]!.id = secVsSlide.id.toUpperCase();
    expect(SlideSectionSchema.safeParse(secVsSlide).success).toBe(false);

    // 2. Duplicate child slide IDs
    const dupSlides: SlideSection = structuredClone(baseSec);
    dupSlides.slides[1]!.id = dupSlides.slides[0]!.id.toUpperCase();
    expect(SlideSectionSchema.safeParse(dupSlides).success).toBe(false);

    // 3. Duplicate child outlineSlideId
    const dupAssoc: SlideSection = structuredClone(baseSec);
    dupAssoc.slides[1]!.outlineSlideId = dupAssoc.slides[0]!.outlineSlideId!.toUpperCase();
    expect(SlideSectionSchema.safeParse(dupAssoc).success).toBe(false);

    // 4. outlineSectionId colliding with child outlineSlideId
    const secAssocVsSlideAssoc: SlideSection = structuredClone(baseSec);
    secAssocVsSlideAssoc.slides[0]!.outlineSlideId =
      secAssocVsSlideAssoc.outlineSectionId!.toUpperCase();
    expect(SlideSectionSchema.safeParse(secAssocVsSlideAssoc).success).toBe(false);

    // 5. outlineSectionId colliding with locally owned slide ID
    const secAssocVsSlideId: SlideSection = structuredClone(baseSec);
    secAssocVsSlideId.outlineSectionId = secAssocVsSlideId.slides[1]!.id.toUpperCase();
    expect(SlideSectionSchema.safeParse(secAssocVsSlideId).success).toBe(false);

    // 6. child outlineSlideId colliding with owning section ID
    const slideAssocVsSecId: SlideSection = structuredClone(baseSec);
    slideAssocVsSecId.slides[0]!.outlineSlideId = slideAssocVsSecId.id.toUpperCase();
    expect(SlideSectionSchema.safeParse(slideAssocVsSecId).success).toBe(false);
  });

  it("rejects all cross-entity owned-ID collisions, invalid outline associations (both traversal orders), empty structures, and assessment fields", () => {
    // Owned ID collisions: root vs section, root vs slide, sec vs sec, sec vs slide, slide vs slide (both orders)
    const rootVsSec = structuredClone(scenarioCConformingDeckFixture);
    rootVsSec.sections[0]!.id = rootVsSec.id.toUpperCase();
    expect(SlideDeckSchema.safeParse(rootVsSec).success).toBe(false);

    const rootVsSlide = structuredClone(scenarioCConformingDeckFixture);
    rootVsSlide.sections[2]!.slides[0]!.id = rootVsSlide.id.toUpperCase();
    expect(SlideDeckSchema.safeParse(rootVsSlide).success).toBe(false);

    const secVsSec = structuredClone(scenarioCConformingDeckFixture);
    secVsSec.sections[2]!.id = secVsSec.sections[0]!.id.toUpperCase();
    expect(SlideDeckSchema.safeParse(secVsSec).success).toBe(false);

    const secVsOtherSlide = structuredClone(scenarioCConformingDeckFixture);
    secVsOtherSlide.sections[0]!.slides[0]!.id = secVsOtherSlide.sections[1]!.id.toUpperCase();
    expect(SlideDeckSchema.safeParse(secVsOtherSlide).success).toBe(false);

    const slideVsSlideCrossSec = structuredClone(scenarioCConformingDeckFixture);
    slideVsSlideCrossSec.sections[2]!.slides[0]!.id =
      slideVsSlideCrossSec.sections[0]!.slides[1]!.id.toUpperCase();
    expect(SlideDeckSchema.safeParse(slideVsSlideCrossSec).success).toBe(false);

    // Descendant associations without deck.outlineId rejected
    const secAssocNoRoot = structuredClone(scenarioCConformingDeckFixture);
    delete secAssocNoRoot.outlineId;
    expect(SlideDeckSchema.safeParse(secAssocNoRoot).success).toBe(false);

    const slideAssocOnlyNoRoot = structuredClone(scenarioAMinimalDeckFixture);
    slideAssocOnlyNoRoot.sections[0]!.slides[0]!.outlineSlideId =
      SLIDE_FIXTURE_IDS.extra.extraOutlineSlideId;
    expect(SlideDeckSchema.safeParse(slideAssocOnlyNoRoot).success).toBe(false);

    // Duplicate outlineSectionId and duplicate outlineSlideId across sections
    const dupOutlineSec = structuredClone(scenarioCConformingDeckFixture);
    dupOutlineSec.sections[2]!.outlineSectionId =
      dupOutlineSec.sections[0]!.outlineSectionId!.toUpperCase();
    expect(SlideDeckSchema.safeParse(dupOutlineSec).success).toBe(false);

    const dupOutlineSlide = structuredClone(scenarioCConformingDeckFixture);
    dupOutlineSlide.sections[2]!.slides[0]!.outlineSlideId =
      dupOutlineSlide.sections[0]!.slides[0]!.outlineSlideId!.toUpperCase();
    expect(SlideDeckSchema.safeParse(dupOutlineSlide).success).toBe(false);

    // Cross-category association collisions in BOTH traversal orders
    const rootAssocVsSecAssoc = structuredClone(scenarioCConformingDeckFixture);
    rootAssocVsSecAssoc.sections[1]!.outlineSectionId =
      rootAssocVsSecAssoc.outlineId!.toUpperCase();
    expect(SlideDeckSchema.safeParse(rootAssocVsSecAssoc).success).toBe(false);

    const rootAssocVsSlideAssoc = structuredClone(scenarioCConformingDeckFixture);
    rootAssocVsSlideAssoc.sections[1]!.slides[0]!.outlineSlideId =
      rootAssocVsSlideAssoc.outlineId!.toUpperCase();
    expect(SlideDeckSchema.safeParse(rootAssocVsSlideAssoc).success).toBe(false);

    // Forward order: sec[0].outlineSectionId === sec[2].slides[0].outlineSlideId
    const secAssocVsSlideAssocFwd = structuredClone(scenarioCConformingDeckFixture);
    secAssocVsSlideAssocFwd.sections[2]!.slides[0]!.outlineSlideId =
      secAssocVsSlideAssocFwd.sections[0]!.outlineSectionId!.toUpperCase();
    expect(SlideDeckSchema.safeParse(secAssocVsSlideAssocFwd).success).toBe(false);

    // Reverse order: sec[0].slides[0].outlineSlideId === sec[2].outlineSectionId
    const secAssocVsSlideAssocRev = structuredClone(scenarioCConformingDeckFixture);
    secAssocVsSlideAssocRev.sections[0]!.slides[0]!.outlineSlideId =
      secAssocVsSlideAssocRev.sections[2]!.outlineSectionId!.toUpperCase();
    expect(SlideDeckSchema.safeParse(secAssocVsSlideAssocRev).success).toBe(false);

    // Association colliding with deck-owned ID in reverse order: sec[0].slides[0].outlineSlideId === sec[2].id
    const slideAssocVsLaterOwned = structuredClone(scenarioCConformingDeckFixture);
    slideAssocVsLaterOwned.sections[0]!.slides[0]!.outlineSlideId =
      slideAssocVsLaterOwned.sections[2]!.id.toUpperCase();
    expect(SlideDeckSchema.safeParse(slideAssocVsLaterOwned).success).toBe(false);

    // deck.outlineId colliding with owned slide ID
    const rootAssocVsOwned = structuredClone(scenarioCConformingDeckFixture);
    rootAssocVsOwned.outlineId = rootAssocVsOwned.sections[2]!.slides[0]!.id.toUpperCase();
    expect(SlideDeckSchema.safeParse(rootAssocVsOwned).success).toBe(false);

    // Empty deck, invalid aspect ratio, missing theme, excluded assessment/derived fields
    expect(
      SlideDeckSchema.safeParse({ ...scenarioAMinimalDeckFixture, sections: [] }).success,
    ).toBe(false);
    expect(
      SlideDeckSchema.safeParse({ ...scenarioAMinimalDeckFixture, aspectRatio: "4:3" }).success,
    ).toBe(false);
    for (const extra of [
      { kind: "slides" },
      { slideCount: 2 },
      { sectionCount: 1 },
      { marksHundredths: 100 },
      { questions: [] },
      { html: "<div></div>" },
    ]) {
      expect(SlideDeckSchema.safeParse({ ...scenarioAMinimalDeckFixture, ...extra }).success).toBe(
        false,
      );
    }
  });

  it("handles malformed JSON-compatible payloads cleanly without throwing", () => {
    for (const payload of [
      null,
      undefined,
      "deck",
      99,
      [],
      {},
      { id: 1, title: "Bad", aspectRatio: "16:9", theme: "academic-clean", sections: [null] },
    ]) {
      expect(() => SlideSectionSchema.safeParse(payload)).not.toThrow();
      expect(SlideSectionSchema.safeParse(payload).success).toBe(false);
      expect(() => SlideDeckSchema.safeParse(payload)).not.toThrow();
      expect(SlideDeckSchema.safeParse(payload).success).toBe(false);
    }
  });
});
