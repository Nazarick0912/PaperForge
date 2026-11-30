import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as SharedExports from "../src/index.js";
import {
  SlideDeckSchema,
  SlideGenerationConfigSchema,
  SlideOutlineSchema,
  SlideSchema,
  checkSlideOutlineConformity,
  replaceSlide,
  replaceSlideSection,
  type SectionDividerSlide,
  type Slide,
  type SlideDeck,
  type SlideOutline,
  type SlideSection,
  type TitleAndContentSlide,
  type TwoColumnSlide,
} from "../src/index.js";
import {
  SLIDE_FIXTURE_IDS,
  scenarioAMinimalDeckFixture,
  scenarioBOutlineFixture,
  scenarioCConformingDeckFixture,
  scenarioFAllLayoutsDeckFixture,
  scenarioHIntentionallyEditedDeckFixture,
  scenarioIReplacements,
  scenarioJSectionReplacementFixture,
} from "./fixtures/slides/index.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

describe("checkSlideOutlineConformity", () => {
  it("confirms Scenario C against Scenario B including case-equivalent associations and non-structural wording/theme/notes changes", () => {
    const frozenDeck = deepFreeze(structuredClone(scenarioCConformingDeckFixture));
    const frozenOutline = deepFreeze(structuredClone(scenarioBOutlineFixture));

    expect(checkSlideOutlineConformity(frozenDeck, frozenOutline)).toStrictEqual({
      conforms: true,
      issues: [],
    });

    // Case-variant associations + different title/objectives/notes/theme/sources + unconstrained layout change remain conforming
    const varied = structuredClone(scenarioCConformingDeckFixture);
    varied.title = "Educator Refined Deck Title";
    varied.theme = "deep-navy";
    varied.sourceReferences = [];
    varied.outlineId = varied.outlineId!.toUpperCase();
    varied.sections[1]!.title = "Refined Section Title";
    varied.sections[1]!.learningObjectives = ["Different objective wording."];
    varied.sections[1]!.outlineSectionId = varied.sections[1]!.outlineSectionId!.toUpperCase();
    // Section 1 slide 2 has NO layout constraint in Scenario B -> switching to sectionDivider still conforms
    varied.sections[0]!.slides[1] = {
      id: varied.sections[0]!.slides[1]!.id,
      layout: "sectionDivider",
      title: "Visual Interlude",
      speakerNotes: "Brand-new notes.",
      sourceReferences: [],
      outlineSlideId: varied.sections[0]!.slides[1]!.outlineSlideId!.toUpperCase(),
    };

    expect(SlideDeckSchema.safeParse(varied).success).toBe(true);
    expect(checkSlideOutlineConformity(varied, frozenOutline)).toStrictEqual({
      conforms: true,
      issues: [],
    });
  });

  it("independently exercises all seven SlideOutlineConformityIssueCode values deterministically without crashing on count mismatches", () => {
    // 1. OUTLINE_ID_MISMATCH (missing & wrong)
    const resNoOutline = checkSlideOutlineConformity(
      scenarioAMinimalDeckFixture,
      scenarioBOutlineFixture,
    );
    expect(resNoOutline.conforms).toBe(false);
    if (!resNoOutline.conforms) {
      expect(
        resNoOutline.issues.some((i) => i.code === "OUTLINE_ID_MISMATCH" && i.path === "outlineId"),
      ).toBe(true);
      expect(resNoOutline.issues.some((i) => i.code === "SECTION_COUNT_MISMATCH")).toBe(true);
      // Deterministic ordering verified
      expect(
        checkSlideOutlineConformity(scenarioAMinimalDeckFixture, scenarioBOutlineFixture),
      ).toStrictEqual(resNoOutline);
    }

    const wrongOutlineIdDeck = structuredClone(scenarioCConformingDeckFixture);
    wrongOutlineIdDeck.outlineId = SLIDE_FIXTURE_IDS.extra.extraOutlineId;
    const resWrongId = checkSlideOutlineConformity(wrongOutlineIdDeck, scenarioBOutlineFixture);
    expect(resWrongId.conforms).toBe(false);
    if (!resWrongId.conforms) {
      expect(resWrongId.issues).toEqual([
        expect.objectContaining({ code: "OUTLINE_ID_MISMATCH", path: "outlineId" }),
      ]);
    }

    // 2. OUTLINE_ENTITY_ID_COLLISION (deck-owned ID colliding with an unmapped outline-owned entity)
    const outlineWithExtraSlide = structuredClone(scenarioBOutlineFixture);
    outlineWithExtraSlide.sections[2]!.slides.push({
      id: SLIDE_FIXTURE_IDS.extra.extraOutlineSlideId,
      title: "Unmapped Outline Slide",
      sourceReferences: [],
    });
    const collidingDeck = structuredClone(scenarioCConformingDeckFixture);
    collidingDeck.sections[0]!.slides[0]!.id =
      SLIDE_FIXTURE_IDS.extra.extraOutlineSlideId.toUpperCase();
    expect(SlideDeckSchema.safeParse(collidingDeck).success).toBe(true);
    const resCollision = checkSlideOutlineConformity(collidingDeck, outlineWithExtraSlide);
    expect(resCollision.conforms).toBe(false);
    if (!resCollision.conforms) {
      expect(
        resCollision.issues.some(
          (i) => i.code === "OUTLINE_ENTITY_ID_COLLISION" && i.path === "sections[0].slides[0].id",
        ),
      ).toBe(true);
    }

    // 3. SECTION_COUNT_MISMATCH (missing section & extra section)
    const missingSecDeck = structuredClone(scenarioCConformingDeckFixture);
    missingSecDeck.sections = missingSecDeck.sections.slice(0, 2);
    const resMissingSec = checkSlideOutlineConformity(missingSecDeck, scenarioBOutlineFixture);
    expect(resMissingSec.conforms).toBe(false);
    if (!resMissingSec.conforms) {
      expect(resMissingSec.issues).toEqual([
        expect.objectContaining({ code: "SECTION_COUNT_MISMATCH", path: "sections" }),
      ]);
    }

    // 4. SECTION_ASSOCIATION_MISMATCH (reordered sections)
    const reorderedSecDeck = structuredClone(scenarioCConformingDeckFixture);
    reorderedSecDeck.sections = [
      reorderedSecDeck.sections[1]!,
      reorderedSecDeck.sections[0]!,
      reorderedSecDeck.sections[2]!,
    ];
    const resReorderedSec = checkSlideOutlineConformity(reorderedSecDeck, scenarioBOutlineFixture);
    expect(resReorderedSec.conforms).toBe(false);
    if (!resReorderedSec.conforms) {
      expect(
        resReorderedSec.issues.some(
          (i) =>
            i.code === "SECTION_ASSOCIATION_MISMATCH" && i.path === "sections[0].outlineSectionId",
        ),
      ).toBe(true);
    }

    // 5. SLIDE_COUNT_MISMATCH (different per-section counts with same overall total = 5)
    const shiftedCountsDeck = structuredClone(scenarioCConformingDeckFixture);
    const movedSlide = shiftedCountsDeck.sections[0]!.slides.pop()!;
    shiftedCountsDeck.sections[2]!.slides.push(movedSlide); // [1, 2, 2] vs outline [2, 2, 1]
    expect(SlideDeckSchema.safeParse(shiftedCountsDeck).success).toBe(true);
    const resShifted = checkSlideOutlineConformity(shiftedCountsDeck, scenarioBOutlineFixture);
    expect(resShifted.conforms).toBe(false);
    if (!resShifted.conforms) {
      expect(
        resShifted.issues.some(
          (i) => i.code === "SLIDE_COUNT_MISMATCH" && i.path === "sections[0].slides",
        ),
      ).toBe(true);
      expect(
        resShifted.issues.some(
          (i) => i.code === "SLIDE_COUNT_MISMATCH" && i.path === "sections[2].slides",
        ),
      ).toBe(true);
    }

    // 6 & 7. SLIDE_ASSOCIATION_MISMATCH & SLIDE_LAYOUT_MISMATCH (Scenario H intentionally edited deck)
    expect(SlideDeckSchema.safeParse(scenarioHIntentionallyEditedDeckFixture).success).toBe(true);
    const resH = checkSlideOutlineConformity(
      scenarioHIntentionallyEditedDeckFixture,
      scenarioBOutlineFixture,
    );
    expect(resH.conforms).toBe(false);
    if (!resH.conforms) {
      const codes = resH.issues.map((i) => i.code);
      expect(codes).toContain("SLIDE_ASSOCIATION_MISMATCH");
      expect(codes).toContain("SLIDE_LAYOUT_MISMATCH");
    }
  });
});

describe("replaceSlide — individual slide regeneration", () => {
  it("replaces all four layouts cleanly, preserving frozen inputs, original ID/association spelling, and conformity", () => {
    const cases: ReadonlyArray<
      readonly [string, SlideDeck, string, Slide, number, number, SlideOutline | undefined]
    > = [
      [
        "title",
        scenarioCConformingDeckFixture,
        SLIDE_FIXTURE_IDS.scenarioC.sec1Slide1Id,
        scenarioIReplacements.titleForScenarioC,
        0,
        0,
        scenarioBOutlineFixture,
      ],
      [
        "titleAndContent",
        scenarioCConformingDeckFixture,
        SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
        scenarioIReplacements.titleAndContentForScenarioC,
        1,
        0,
        scenarioBOutlineFixture,
      ],
      [
        "twoColumn",
        scenarioCConformingDeckFixture,
        SLIDE_FIXTURE_IDS.scenarioC.sec2Slide2Id,
        scenarioIReplacements.twoColumnForScenarioC,
        1,
        1,
        scenarioBOutlineFixture,
      ],
      [
        "sectionDivider",
        scenarioFAllLayoutsDeckFixture,
        SLIDE_FIXTURE_IDS.scenarioF.s3DividerId,
        scenarioIReplacements.sectionDividerForScenarioF,
        1,
        0,
        undefined,
      ],
    ];

    for (const [_label, baseDeck, targetId, repFixture, secIdx, slideIdx, outline] of cases) {
      const upperTargetId = targetId.toUpperCase();
      expect(upperTargetId).not.toBe(targetId);

      const upperRep: Slide = {
        ...structuredClone(repFixture),
        id: upperTargetId,
        ...(repFixture.outlineSlideId !== undefined
          ? { outlineSlideId: repFixture.outlineSlideId.toUpperCase() }
          : {}),
      };

      const deckSnap = structuredClone(baseDeck);
      const repSnap = structuredClone(upperRep);
      const frozenDeck = deepFreeze(structuredClone(baseDeck));
      const frozenRep = deepFreeze(upperRep);
      const frozenOutline = outline ? deepFreeze(structuredClone(outline)) : undefined;

      const res = replaceSlide(
        frozenDeck,
        upperTargetId,
        frozenRep,
        frozenOutline ? { outline: frozenOutline } : undefined,
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        const replaced = res.deck.sections[secIdx]!.slides[slideIdx]!;
        expect(replaced.id).toBe(targetId);
        if (repFixture.outlineSlideId !== undefined) {
          expect(replaced.outlineSlideId).toBe(repFixture.outlineSlideId);
        }
        // Unrelated sections and slides unchanged
        expect(res.deck.sections).toHaveLength(deckSnap.sections.length);
        for (let s = 0; s < deckSnap.sections.length; s += 1) {
          if (s !== secIdx) {
            expect(res.deck.sections[s]).toStrictEqual(deckSnap.sections[s]);
          } else {
            for (let sl = 0; sl < deckSnap.sections[s]!.slides.length; sl += 1) {
              if (sl !== slideIdx) {
                expect(res.deck.sections[s]!.slides[sl]).toStrictEqual(
                  deckSnap.sections[s]!.slides[sl],
                );
              }
            }
          }
        }
        if (frozenOutline) {
          expect(checkSlideOutlineConformity(res.deck, frozenOutline).conforms).toBe(true);
        }
      }

      // Frozen inputs strictly unchanged
      expect(frozenDeck).toStrictEqual(deckSnap);
      expect(frozenRep).toStrictEqual(repSnap);
    }
  });

  it("satisfies the exact 4-row outlineSlideId own-property preservation matrix, replaceable optional transitions, and unrelated Object.hasOwn preservation", () => {
    const matrix: ReadonlyArray<readonly [boolean, boolean, boolean]> = [
      // [origHasOwnUndefined, repHasOwnUndefined, expectedReturnedHasOwn]
      [false, false, false],
      [false, true, false],
      [true, false, true],
      [true, true, true],
    ];

    for (const [origHasOwn, repHasOwn, expectedHasOwn] of matrix) {
      const deck = structuredClone(scenarioFAllLayoutsDeckFixture);
      // Set explicit undefined on unrelated fields (subtitle, speakerNotes, heading, learningObjectives, outlineSectionId)
      deck.sections[0]!.learningObjectives = undefined;
      deck.sections[0]!.outlineSectionId = undefined;
      deck.sections[0]!.slides[0]!.subtitle = undefined;
      deck.sections[0]!.slides[1]!.speakerNotes = undefined;
      (deck.sections[1]!.slides[1] as TwoColumnSlide).leftColumn.heading = undefined;
      delete (deck.sections[1]!.slides[1] as TwoColumnSlide).rightColumn.heading;

      const targetSlide = deck.sections[1]!.slides[0]!;
      if (origHasOwn) {
        targetSlide.outlineSlideId = undefined;
      } else {
        delete targetSlide.outlineSlideId;
      }

      const rep: SectionDividerSlide = structuredClone(
        scenarioIReplacements.sectionDividerForScenarioF,
      );
      // Test replaceable subtitle & speakerNotes transitions (remove subtitle, add speakerNotes)
      delete rep.subtitle;
      rep.speakerNotes = "Freshly added speaker notes.";
      if (repHasOwn) {
        rep.outlineSlideId = undefined;
      } else {
        delete rep.outlineSlideId;
      }

      const snap = structuredClone(deck);
      const res = replaceSlide(deepFreeze(deck), targetSlide.id, deepFreeze(rep));
      expect(res.ok).toBe(true);
      if (res.ok) {
        const updated = res.deck.sections[1]!.slides[0]!;
        expect(Object.hasOwn(updated, "outlineSlideId")).toBe(expectedHasOwn);
        if (expectedHasOwn) {
          expect(updated.outlineSlideId).toBeUndefined();
        }
        // Replaceable fields follow replacement
        expect(Object.hasOwn(updated, "subtitle")).toBe(false);
        expect(updated.speakerNotes).toBe("Freshly added speaker notes.");

        // Unrelated explicit undefined & omitted own properties preserved verbatim
        expect(Object.hasOwn(res.deck.sections[0]!, "learningObjectives")).toBe(true);
        expect(Object.hasOwn(res.deck.sections[0]!, "outlineSectionId")).toBe(true);
        expect(Object.hasOwn(res.deck.sections[0]!.slides[0]!, "subtitle")).toBe(true);
        expect(Object.hasOwn(res.deck.sections[0]!.slides[1]!, "speakerNotes")).toBe(true);
        const unrelatedTwoCol = res.deck.sections[1]!.slides[1] as TwoColumnSlide;
        expect(Object.hasOwn(unrelatedTwoCol.leftColumn, "heading")).toBe(true);
        expect(Object.hasOwn(unrelatedTwoCol.rightColumn, "heading")).toBe(false);
        expect(res.deck.sections[0]).toStrictEqual(snap.sections[0]);
        expect(res.deck.sections[1]!.slides[1]).toStrictEqual(snap.sections[1]!.slides[1]);
      }
    }

    // Explicitly verify replaceable optional transitions: present -> explicit undefined & omitted -> present
    // across subtitle, speakerNotes, column heading, and section learningObjectives
    const twoColDeck = structuredClone(scenarioFAllLayoutsDeckFixture);
    const twoColRep: TwoColumnSlide = {
      ...structuredClone(twoColDeck.sections[1]!.slides[1] as TwoColumnSlide),
      subtitle: "Added Subtitle", // omitted -> present
      speakerNotes: undefined, // omitted -> explicit undefined
      leftColumn: {
        heading: undefined, // present -> explicit undefined
        content: (twoColDeck.sections[1]!.slides[1] as TwoColumnSlide).leftColumn.content,
      },
      rightColumn: {
        heading: "Updated Right Heading", // value A -> value B
        content: (twoColDeck.sections[1]!.slides[1] as TwoColumnSlide).rightColumn.content,
      },
    };
    const rTwoColTransitions = replaceSlide(
      deepFreeze(twoColDeck),
      SLIDE_FIXTURE_IDS.scenarioF.s4TwoColId,
      deepFreeze(twoColRep),
    );
    expect(rTwoColTransitions.ok).toBe(true);
    if (rTwoColTransitions.ok) {
      const updated = rTwoColTransitions.deck.sections[1]!.slides[1] as TwoColumnSlide;
      expect(updated.subtitle).toBe("Added Subtitle");
      expect(Object.hasOwn(updated, "speakerNotes")).toBe(true);
      expect(updated.speakerNotes).toBeUndefined();
      expect(Object.hasOwn(updated.leftColumn, "heading")).toBe(true);
      expect(updated.leftColumn.heading).toBeUndefined();
      expect(updated.rightColumn.heading).toBe("Updated Right Heading");
    }

    // Section learningObjectives: present -> explicit undefined AND omitted -> present
    const secWithExplicitUndefObj: SlideSection = {
      ...structuredClone(scenarioFAllLayoutsDeckFixture.sections[1]!),
      learningObjectives: undefined,
    };
    const rSecUndefObj = replaceSlideSection(
      deepFreeze(structuredClone(scenarioFAllLayoutsDeckFixture)),
      SLIDE_FIXTURE_IDS.scenarioF.sec2Id,
      deepFreeze(secWithExplicitUndefObj),
    );
    expect(rSecUndefObj.ok).toBe(true);
    if (rSecUndefObj.ok) {
      expect(Object.hasOwn(rSecUndefObj.deck.sections[1]!, "learningObjectives")).toBe(true);
      expect(rSecUndefObj.deck.sections[1]!.learningObjectives).toBeUndefined();
    }

    const secAddObj: SlideSection = {
      ...structuredClone(scenarioFAllLayoutsDeckFixture.sections[0]!),
      learningObjectives: ["Added objective on Section 1."],
    };
    const rSecAddObj = replaceSlideSection(
      deepFreeze(structuredClone(scenarioFAllLayoutsDeckFixture)),
      SLIDE_FIXTURE_IDS.scenarioF.sec1Id,
      deepFreeze(secAddObj),
    );
    expect(rSecAddObj.ok).toBe(true);
    if (rSecAddObj.ok) {
      expect(rSecAddObj.deck.sections[0]!.learningObjectives).toEqual([
        "Added objective on Section 1.",
      ]);
    }
  });

  it("independently exercises all 10 legitimately reachable replaceSlide failure codes atomically without mutating frozen inputs", () => {
    const frozenDeck = deepFreeze(structuredClone(scenarioCConformingDeckFixture));
    const frozenRep = deepFreeze(
      structuredClone(scenarioIReplacements.titleAndContentForScenarioC),
    );

    // 1. INVALID_DECK
    const rBadDeck = replaceSlide(
      { ...scenarioCConformingDeckFixture, sections: [] } as unknown as SlideDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
      frozenRep,
    );
    expect(rBadDeck.ok).toBe(false);
    if (!rBadDeck.ok) expect(rBadDeck.issues.some((i) => i.code === "INVALID_DECK")).toBe(true);

    // 2. INVALID_TARGET_ID
    const rBadTarget = replaceSlide(frozenDeck, "not-a-uuid", frozenRep);
    expect(rBadTarget.ok).toBe(false);
    if (!rBadTarget.ok)
      expect(rBadTarget.issues.some((i) => i.code === "INVALID_TARGET_ID")).toBe(true);

    // 3. INVALID_REPLACEMENT
    const rBadRep = replaceSlide(frozenDeck, SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id, {
      ...scenarioIReplacements.titleAndContentForScenarioC,
      title: "   ",
    });
    expect(rBadRep.ok).toBe(false);
    if (!rBadRep.ok)
      expect(rBadRep.issues.some((i) => i.code === "INVALID_REPLACEMENT")).toBe(true);

    // 4. INVALID_OUTLINE
    const rBadOutline = replaceSlide(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
      frozenRep,
      { outline: { ...scenarioBOutlineFixture, sections: [] } as unknown as SlideOutline },
    );
    expect(rBadOutline.ok).toBe(false);
    if (!rBadOutline.ok)
      expect(rBadOutline.issues.some((i) => i.code === "INVALID_OUTLINE")).toBe(true);

    // 5. TARGET_NOT_FOUND
    const rNotFound = replaceSlide(frozenDeck, SLIDE_FIXTURE_IDS.extra.unknownId, frozenRep);
    expect(rNotFound.ok).toBe(false);
    if (!rNotFound.ok)
      expect(rNotFound.issues.some((i) => i.code === "TARGET_NOT_FOUND")).toBe(true);

    // 6. TARGET_NOT_SLIDE (root & section)
    for (const nonSlideId of [
      SLIDE_FIXTURE_IDS.scenarioC.deckId,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
    ]) {
      const rNotSlide = replaceSlide(frozenDeck, nonSlideId, frozenRep);
      expect(rNotSlide.ok).toBe(false);
      if (!rNotSlide.ok)
        expect(rNotSlide.issues.some((i) => i.code === "TARGET_NOT_SLIDE")).toBe(true);
    }

    // 7. IDENTITY_MISMATCH
    const rIdMismatch = replaceSlide(frozenDeck, SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id, {
      ...scenarioIReplacements.titleAndContentForScenarioC,
      id: SLIDE_FIXTURE_IDS.extra.extraSlide1Id,
    });
    expect(rIdMismatch.ok).toBe(false);
    if (!rIdMismatch.ok)
      expect(rIdMismatch.issues.some((i) => i.code === "IDENTITY_MISMATCH")).toBe(true);

    // 8. LAYOUT_MISMATCH
    const rLayoutMismatch = replaceSlide(frozenDeck, SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id, {
      id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
      layout: "sectionDivider",
      title: "Disallowed Layout Switch",
      sourceReferences: [],
      outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide1Id,
    });
    expect(rLayoutMismatch.ok).toBe(false);
    if (!rLayoutMismatch.ok) {
      expect(
        rLayoutMismatch.issues.some(
          (i) => i.code === "LAYOUT_MISMATCH" && i.path === "sections[1].slides[0].layout",
        ),
      ).toBe(true);
    }

    // 9. OUTLINE_ASSOCIATION_MISMATCH (remove, change, add)
    const removedAssocRep: TitleAndContentSlide = structuredClone(
      scenarioIReplacements.titleAndContentForScenarioC,
    );
    delete removedAssocRep.outlineSlideId;
    const rAssocRemove = replaceSlide(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
      removedAssocRep,
    );
    expect(rAssocRemove.ok).toBe(false);
    if (!rAssocRemove.ok) {
      expect(rAssocRemove.issues.some((i) => i.code === "OUTLINE_ASSOCIATION_MISMATCH")).toBe(true);
    }

    const changedAssocRep = {
      ...structuredClone(scenarioIReplacements.titleAndContentForScenarioC),
      outlineSlideId: SLIDE_FIXTURE_IDS.extra.extraOutlineSlideId,
    };
    const rAssocChange = replaceSlide(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
      changedAssocRep,
    );
    expect(rAssocChange.ok).toBe(false);
    if (!rAssocChange.ok) {
      expect(rAssocChange.issues.some((i) => i.code === "OUTLINE_ASSOCIATION_MISMATCH")).toBe(true);
    }

    const addedAssocRep = {
      ...structuredClone(scenarioIReplacements.sectionDividerForScenarioF),
      outlineSlideId: SLIDE_FIXTURE_IDS.extra.extraOutlineSlideId,
    };
    const rAssocAdd = replaceSlide(
      scenarioFAllLayoutsDeckFixture,
      SLIDE_FIXTURE_IDS.scenarioF.s3DividerId,
      addedAssocRep,
    );
    expect(rAssocAdd.ok).toBe(false);
    if (!rAssocAdd.ok) {
      expect(rAssocAdd.issues.some((i) => i.code === "OUTLINE_ASSOCIATION_MISMATCH")).toBe(true);
    }

    // 10. OUTLINE_NONCONFORMITY (pre-existing nonconformity rejected with outline, yet allowed without outline)
    const frozenH = deepFreeze(structuredClone(scenarioHIntentionallyEditedDeckFixture));
    const repForSec3Slide = {
      ...structuredClone(scenarioHIntentionallyEditedDeckFixture.sections[2]!.slides[0]!),
      title: "Updated Summary Slide",
    };
    expect(
      replaceSlide(frozenH, SLIDE_FIXTURE_IDS.scenarioC.sec3Slide1Id, repForSec3Slide).ok,
    ).toBe(true);
    const rNonConf = replaceSlide(
      frozenH,
      SLIDE_FIXTURE_IDS.scenarioC.sec3Slide1Id,
      repForSec3Slide,
      { outline: scenarioBOutlineFixture },
    );
    expect(rNonConf.ok).toBe(false);
    if (!rNonConf.ok) {
      expect(rNonConf.issues.some((i) => i.code === "OUTLINE_NONCONFORMITY")).toBe(true);
    }

    // Frozen inputs strictly unchanged after every failed attempt
    expect(frozenDeck).toStrictEqual(scenarioCConformingDeckFixture);
    expect(frozenRep).toStrictEqual(scenarioIReplacements.titleAndContentForScenarioC);
  });
});

describe("replaceSlideSection — complete section regeneration", () => {
  it("replaces Scenario C Core Concepts section atomically (Scenario J), preserving IDs, order, count, layouts, associations, and conformity", () => {
    const upperTargetSecId = SLIDE_FIXTURE_IDS.scenarioC.sec2Id.toUpperCase();
    const upperRepSec: SlideSection = {
      ...structuredClone(scenarioJSectionReplacementFixture),
      id: upperTargetSecId,
      outlineSectionId: SLIDE_FIXTURE_IDS.scenarioB.sec2Id.toUpperCase(),
      slides: [
        {
          ...structuredClone(scenarioJSectionReplacementFixture.slides[0]!),
          id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id.toUpperCase(),
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide1Id.toUpperCase(),
        },
        {
          ...structuredClone(scenarioJSectionReplacementFixture.slides[1]!),
          id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide2Id.toUpperCase(),
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide2Id.toUpperCase(),
        },
      ],
    };

    const deckSnap = structuredClone(scenarioCConformingDeckFixture);
    const repSnap = structuredClone(upperRepSec);
    const frozenDeck = deepFreeze(structuredClone(scenarioCConformingDeckFixture));
    const frozenRep = deepFreeze(upperRepSec);
    const frozenOutline = deepFreeze(structuredClone(scenarioBOutlineFixture));

    const res = replaceSlideSection(frozenDeck, upperTargetSecId, frozenRep, {
      outline: frozenOutline,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.deck.sections).toHaveLength(3);
      const replacedSec = res.deck.sections[1]!;
      expect(replacedSec.id).toBe(SLIDE_FIXTURE_IDS.scenarioC.sec2Id);
      expect(replacedSec.outlineSectionId).toBe(SLIDE_FIXTURE_IDS.scenarioB.sec2Id);
      expect(replacedSec.title).toBe("Core Concepts — Regenerated Deep Dive");
      expect(replacedSec.slides).toHaveLength(2);
      expect(replacedSec.slides[0]!.id).toBe(SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id);
      expect(replacedSec.slides[0]!.outlineSlideId).toBe(SLIDE_FIXTURE_IDS.scenarioB.sec2Slide1Id);
      expect(replacedSec.slides[1]!.id).toBe(SLIDE_FIXTURE_IDS.scenarioC.sec2Slide2Id);
      expect(replacedSec.slides[1]!.outlineSlideId).toBe(SLIDE_FIXTURE_IDS.scenarioB.sec2Slide2Id);

      // Unrelated sections unchanged
      expect(res.deck.sections[0]).toStrictEqual(deckSnap.sections[0]);
      expect(res.deck.sections[2]).toStrictEqual(deckSnap.sections[2]);
      expect(checkSlideOutlineConformity(res.deck, frozenOutline).conforms).toBe(true);
    }

    expect(frozenDeck).toStrictEqual(deckSnap);
    expect(frozenRep).toStrictEqual(repSnap);
  });

  it("preserves the 4-row association own-property matrix on outlineSectionId and mixed child outlineSlideIds plus replaceable learningObjectives transitions", () => {
    const matrix: ReadonlyArray<readonly [boolean, boolean, boolean]> = [
      [false, false, false],
      [false, true, false],
      [true, false, true],
      [true, true, true],
    ];

    for (const [origHasOwn, repHasOwn, expectedHasOwn] of matrix) {
      const deck = structuredClone(scenarioFAllLayoutsDeckFixture);
      const sec = deck.sections[1]!;
      // Set target section's outlineSectionId and mixed child slide 0 (same matrix) + child slide 1 (inverse)
      if (origHasOwn) {
        sec.outlineSectionId = undefined;
        sec.slides[0]!.outlineSlideId = undefined;
        delete sec.slides[1]!.outlineSlideId;
      } else {
        delete sec.outlineSectionId;
        delete sec.slides[0]!.outlineSlideId;
        sec.slides[1]!.outlineSlideId = undefined;
      }

      const repSec = structuredClone(sec);
      // Replaceable learningObjectives removed on replacement
      delete repSec.learningObjectives;
      if (repHasOwn) {
        repSec.outlineSectionId = undefined;
        repSec.slides[0]!.outlineSlideId = undefined;
        delete repSec.slides[1]!.outlineSlideId;
      } else {
        delete repSec.outlineSectionId;
        delete repSec.slides[0]!.outlineSlideId;
        repSec.slides[1]!.outlineSlideId = undefined;
      }

      const res = replaceSlideSection(deepFreeze(deck), sec.id, deepFreeze(repSec));
      expect(res.ok).toBe(true);
      if (res.ok) {
        const updatedSec = res.deck.sections[1]!;
        expect(Object.hasOwn(updatedSec, "outlineSectionId")).toBe(expectedHasOwn);
        expect(Object.hasOwn(updatedSec.slides[0]!, "outlineSlideId")).toBe(expectedHasOwn);
        expect(Object.hasOwn(updatedSec.slides[1]!, "outlineSlideId")).toBe(!origHasOwn);
        expect(Object.hasOwn(updatedSec, "learningObjectives")).toBe(false);
      }
    }
  });

  it("independently exercises all 13 legitimately reachable replaceSlideSection failure codes (Scenario K)", () => {
    const frozenDeck = deepFreeze(structuredClone(scenarioCConformingDeckFixture));
    const frozenRepSec = deepFreeze(structuredClone(scenarioJSectionReplacementFixture));

    // 1. INVALID_DECK
    const rBadDeck = replaceSlideSection(
      { ...scenarioCConformingDeckFixture, sections: [] } as unknown as SlideDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      frozenRepSec,
    );
    expect(rBadDeck.ok).toBe(false);
    if (!rBadDeck.ok) expect(rBadDeck.issues.some((i) => i.code === "INVALID_DECK")).toBe(true);

    // 2. INVALID_TARGET_ID
    const rBadTarget = replaceSlideSection(frozenDeck, "invalid", frozenRepSec);
    expect(rBadTarget.ok).toBe(false);
    if (!rBadTarget.ok)
      expect(rBadTarget.issues.some((i) => i.code === "INVALID_TARGET_ID")).toBe(true);

    // 3. INVALID_REPLACEMENT (including duplicate slide IDs inside replacement section)
    const dupSlideRepSec = structuredClone(scenarioJSectionReplacementFixture);
    dupSlideRepSec.slides[1]!.id = dupSlideRepSec.slides[0]!.id.toUpperCase();
    const rBadRep = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      dupSlideRepSec,
    );
    expect(rBadRep.ok).toBe(false);
    if (!rBadRep.ok)
      expect(rBadRep.issues.some((i) => i.code === "INVALID_REPLACEMENT")).toBe(true);

    // 4. INVALID_OUTLINE
    const rBadOutline = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      frozenRepSec,
      { outline: { ...scenarioBOutlineFixture, sections: [] } as unknown as SlideOutline },
    );
    expect(rBadOutline.ok).toBe(false);
    if (!rBadOutline.ok)
      expect(rBadOutline.issues.some((i) => i.code === "INVALID_OUTLINE")).toBe(true);

    // 5. TARGET_NOT_FOUND
    const rNotFound = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.extra.unknownId,
      frozenRepSec,
    );
    expect(rNotFound.ok).toBe(false);
    if (!rNotFound.ok)
      expect(rNotFound.issues.some((i) => i.code === "TARGET_NOT_FOUND")).toBe(true);

    // 6. TARGET_NOT_SECTION (root & slide)
    for (const nonSecId of [
      SLIDE_FIXTURE_IDS.scenarioC.deckId,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
    ]) {
      const rNotSec = replaceSlideSection(frozenDeck, nonSecId, frozenRepSec);
      expect(rNotSec.ok).toBe(false);
      if (!rNotSec.ok)
        expect(rNotSec.issues.some((i) => i.code === "TARGET_NOT_SECTION")).toBe(true);
    }

    // 7. IDENTITY_MISMATCH
    const rIdMismatch = replaceSlideSection(frozenDeck, SLIDE_FIXTURE_IDS.scenarioC.sec2Id, {
      ...structuredClone(scenarioJSectionReplacementFixture),
      id: SLIDE_FIXTURE_IDS.extra.extraSectionId,
    });
    expect(rIdMismatch.ok).toBe(false);
    if (!rIdMismatch.ok)
      expect(rIdMismatch.issues.some((i) => i.code === "IDENTITY_MISMATCH")).toBe(true);

    // 8. OUTLINE_ASSOCIATION_MISMATCH (section level & child slide level)
    const badSecAssoc = {
      ...structuredClone(scenarioJSectionReplacementFixture),
      outlineSectionId: SLIDE_FIXTURE_IDS.extra.extraOutlineSecId,
    };
    const rSecAssoc = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      badSecAssoc,
    );
    expect(rSecAssoc.ok).toBe(false);
    if (!rSecAssoc.ok) {
      expect(
        rSecAssoc.issues.some(
          (i) =>
            i.code === "OUTLINE_ASSOCIATION_MISMATCH" && i.path === "sections[1].outlineSectionId",
        ),
      ).toBe(true);
    }

    const badChildAssoc = structuredClone(scenarioJSectionReplacementFixture);
    badChildAssoc.slides[1]!.outlineSlideId = SLIDE_FIXTURE_IDS.extra.extraOutlineSlideId;
    const rChildAssoc = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      badChildAssoc,
    );
    expect(rChildAssoc.ok).toBe(false);
    if (!rChildAssoc.ok) {
      expect(
        rChildAssoc.issues.some(
          (i) =>
            i.code === "OUTLINE_ASSOCIATION_MISMATCH" &&
            i.path === "sections[1].slides[1].outlineSlideId",
        ),
      ).toBe(true);
    }

    // 9. MISSING_SLIDE_IDENTITY (only 1 of 2 slides supplied)
    const missingSlideSec: SlideSection = {
      ...structuredClone(scenarioJSectionReplacementFixture),
      slides: [structuredClone(scenarioJSectionReplacementFixture.slides[0]!)],
    };
    const rMissing = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      missingSlideSec,
    );
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) {
      expect(rMissing.issues.map((i) => i.code)).toEqual(["MISSING_SLIDE_IDENTITY"]);
    }

    // 10. UNEXPECTED_SLIDE_IDENTITY (extra slide appended, AND foreign slide ID from Section 1)
    const extraSlideSec: SlideSection = {
      ...structuredClone(scenarioJSectionReplacementFixture),
      slides: [
        ...structuredClone(scenarioJSectionReplacementFixture.slides),
        {
          id: SLIDE_FIXTURE_IDS.extra.extraSlide1Id,
          layout: "sectionDivider",
          title: "Extra Slide",
          sourceReferences: [],
        },
      ],
    };
    const rExtra = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      extraSlideSec,
    );
    expect(rExtra.ok).toBe(false);
    if (!rExtra.ok) {
      expect(rExtra.issues.map((i) => i.code)).toEqual(["UNEXPECTED_SLIDE_IDENTITY"]);
    }

    // Simultaneous MISSING_SLIDE_IDENTITY + UNEXPECTED_SLIDE_IDENTITY (replacing S2 with foreign Sec1 slide ID)
    // Must report BOTH missing and unexpected and must NOT emit SLIDE_ORDER_MISMATCH!
    const swappedWithForeign: SlideSection = {
      ...structuredClone(scenarioJSectionReplacementFixture),
      slides: [
        structuredClone(scenarioJSectionReplacementFixture.slides[0]!),
        {
          ...structuredClone(scenarioJSectionReplacementFixture.slides[1]!),
          id: SLIDE_FIXTURE_IDS.scenarioC.sec1Slide1Id, // foreign slide ID owned by Section 1
        },
      ],
    };
    const rBoth = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      swappedWithForeign,
    );
    expect(rBoth.ok).toBe(false);
    if (!rBoth.ok) {
      expect(rBoth.issues.some((i) => i.code === "MISSING_SLIDE_IDENTITY")).toBe(true);
      expect(rBoth.issues.some((i) => i.code === "UNEXPECTED_SLIDE_IDENTITY")).toBe(true);
      expect(rBoth.issues.some((i) => i.code === "SLIDE_ORDER_MISMATCH")).toBe(false);
    }

    // 11. SLIDE_ORDER_MISMATCH (exact same identity set in reversed sequence)
    const reorderedSec: SlideSection = {
      ...structuredClone(scenarioJSectionReplacementFixture),
      slides: [
        structuredClone(scenarioJSectionReplacementFixture.slides[1]!),
        structuredClone(scenarioJSectionReplacementFixture.slides[0]!),
      ],
    };
    const rOrder = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      reorderedSec,
    );
    expect(rOrder.ok).toBe(false);
    if (!rOrder.ok) {
      expect(rOrder.issues).toEqual([
        expect.objectContaining({ code: "SLIDE_ORDER_MISMATCH", path: "sections[1].slides" }),
      ]);
    }

    // 12. LAYOUT_MISMATCH (child slide layout flipped)
    const flippedLayoutSec: SlideSection = {
      ...structuredClone(scenarioJSectionReplacementFixture),
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
          layout: "sectionDivider",
          title: "Wrong Layout",
          sourceReferences: [],
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide1Id,
        },
        structuredClone(scenarioJSectionReplacementFixture.slides[1]!),
      ],
    };
    const rLayout = replaceSlideSection(
      frozenDeck,
      SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      flippedLayoutSec,
    );
    expect(rLayout.ok).toBe(false);
    if (!rLayout.ok) {
      expect(
        rLayout.issues.some(
          (i) => i.code === "LAYOUT_MISMATCH" && i.path === "sections[1].slides[0].layout",
        ),
      ).toBe(true);
    }

    // 13. OUTLINE_NONCONFORMITY (unrelated pre-existing nonconformity in Scenario H rejected when outline supplied)
    const frozenH = deepFreeze(structuredClone(scenarioHIntentionallyEditedDeckFixture));
    const validSec3Rep = {
      ...structuredClone(scenarioHIntentionallyEditedDeckFixture.sections[2]!),
      title: "Updated Summary",
    };
    expect(replaceSlideSection(frozenH, SLIDE_FIXTURE_IDS.scenarioC.sec3Id, validSec3Rep).ok).toBe(
      true,
    );
    const rNonConf = replaceSlideSection(
      frozenH,
      SLIDE_FIXTURE_IDS.scenarioC.sec3Id,
      validSec3Rep,
      { outline: scenarioBOutlineFixture },
    );
    expect(rNonConf.ok).toBe(false);
    if (!rNonConf.ok) {
      expect(rNonConf.issues.some((i) => i.code === "OUTLINE_NONCONFORMITY")).toBe(true);
    }

    // Frozen inputs strictly unchanged after every failed attempt
    expect(frozenDeck).toStrictEqual(scenarioCConformingDeckFixture);
    expect(frozenRepSec).toStrictEqual(scenarioJSectionReplacementFixture);
  });
});

describe("Public @paperforge/shared runtime export surface (105 prior exports preserved) and Zod 4.6.7 JSON Schema probe", () => {
  it("preserves all 105 approved PF-02.6 baseline runtime exports (81 prior + 21 slide schemas + 3 utilities) and excludes internal helpers", () => {
    const expectedPrior105RuntimeExports = [
      // Infrastructure (5)
      "ApiErrorCodeSchema",
      "ApiErrorResponseSchema",
      "EchoRequestSchema",
      "EchoResponseSchema",
      "HealthResponseSchema",
      // SourceDocument PF-02.2 (9)
      "ExtractionStatusSchema",
      "ExtractionWarningCodeSchema",
      "ExtractionWarningSchema",
      "SourceDocumentFormatSchema",
      "SourceDocumentSchema",
      "SourceLocatorSchema",
      "SourceReferenceSchema",
      "SourceSegmentSchema",
      "sourceReferenceResolves",
      // PortableContent PF-02.3 (11)
      "BlockMathSchema",
      "ContentBlockSchema",
      "InlineMathNodeSchema",
      "InlineNodeSchema",
      "ListItemSchema",
      "OrderedListBlockSchema",
      "ParagraphBlockSchema",
      "PortableContentSchema",
      "TextInlineNodeSchema",
      "TextMarkSchema",
      "UnorderedListBlockSchema",
      // Assessment foundation & mark utilities PF-02.3 (10)
      "AssessmentBaseSchema",
      "CognitiveLevelSchema",
      "DifficultyLevelSchema",
      "GradedQuestionBaseSchema",
      "MARK_UNITS_PER_MARK",
      "MarkUnitsSchema",
      "QuestionBaseSchema",
      "SourceReferenceListSchema",
      "formatMarkUnits",
      "parseMarkUnits",
      // Examination contracts & utilities PF-02.4 (31)
      "ExamAnsweringPolicySchema",
      "ExamAssessmentSchema",
      "ExamBlueprintCandidateGroupSlotSchema",
      "ExamBlueprintCandidateItemSchema",
      "ExamBlueprintCandidateLeafSlotSchema",
      "ExamBlueprintCandidateSchema",
      "ExamBlueprintCandidateSectionSchema",
      "ExamBlueprintCandidateSubGroupSlotSchema",
      "ExamBlueprintCandidateSubItemSchema",
      "ExamBlueprintExtractionIssueCodeSchema",
      "ExamBlueprintExtractionIssueSchema",
      "ExamBlueprintGroupSlotSchema",
      "ExamBlueprintItemSchema",
      "ExamBlueprintLeafSlotSchema",
      "ExamBlueprintSchema",
      "ExamBlueprintSectionSchema",
      "ExamBlueprintSubGroupSlotSchema",
      "ExamBlueprintSubItemSchema",
      "ExamLeafQuestionSchema",
      "ExamMarkingCriterionSchema",
      "ExamMarkingGuidanceSchema",
      "ExamQuestionGroupSchema",
      "ExamQuestionItemSchema",
      "ExamSectionSchema",
      "ExamSubquestionGroupSchema",
      "ExamSubquestionItemSchema",
      "StatedMarkTotalSchema",
      "calculateExamAssessmentMarks",
      "calculateExamBlueprintMarks",
      "checkExamBlueprintConformity",
      "replaceExamLeafQuestion",
      // Quiz contracts & utilities PF-02.5 (15)
      "QuizAssessmentSchema",
      "QuizFillInBlankPromptSchema",
      "QuizFillInBlankQuestionSchema",
      "QuizGenerationConfigSchema",
      "QuizMcqOptionSchema",
      "QuizMcqQuestionSchema",
      "QuizQuestionKindSchema",
      "QuizQuestionSchema",
      "QuizShortAnswerQuestionSchema",
      "QuizShortAnswerResponseSchema",
      "QuizTextMatchingPolicySchema",
      "QuizTrueFalseQuestionSchema",
      "calculateQuizAssessmentMarks",
      "checkQuizGenerationConformity",
      "replaceQuizQuestion",
      // Slide contracts & utilities PF-02.6 (24)
      "SectionDividerSlideSchema",
      "SlideAspectRatioSchema",
      "SlideColumnSchema",
      "SlideContentBlockSchema",
      "SlideContentSchema",
      "SlideDeckSchema",
      "SlideGenerationConfigSchema",
      "SlideLayoutKindSchema",
      "SlideListItemSchema",
      "SlideOrderedListBlockSchema",
      "SlideOutlineSchema",
      "SlideOutlineSectionSchema",
      "SlideOutlineSlideSchema",
      "SlideParagraphBlockSchema",
      "SlideSchema",
      "SlideSectionSchema",
      "SlideThemeIdSchema",
      "SlideUnorderedListBlockSchema",
      "TitleAndContentSlideSchema",
      "TitleSlideSchema",
      "TwoColumnSlideSchema",
      "checkSlideOutlineConformity",
      "replaceSlide",
      "replaceSlideSection",
    ].sort();

    expect(Object.keys(SharedExports)).toEqual(
      expect.arrayContaining(expectedPrior105RuntimeExports),
    );
    expect(expectedPrior105RuntimeExports).toHaveLength(105);
    expect("SlideBaseSchema" in SharedExports).toBe(false);
  });

  it("converts SlideGenerationConfigSchema, SlideOutlineSchema, SlideSchema, and SlideDeckSchema via z.toJSONSchema()", () => {
    // Structural serializability probe only — does not encode custom identity/association refinements
    // and does not claim live Gemini structured-output compatibility.
    for (const schema of [
      SlideGenerationConfigSchema,
      SlideOutlineSchema,
      SlideSchema,
      SlideDeckSchema,
    ]) {
      const jsonSchema = z.toJSONSchema(schema);
      const serialized = JSON.stringify(jsonSchema);
      expect(jsonSchema).toBeTypeOf("object");
      expect(serialized.length).toBeGreaterThan(0);
    }
  });
});
