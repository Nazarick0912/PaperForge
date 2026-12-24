import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AssessmentPresentationProfileSchema as profile,
  DEFAULT_PRESENTATION_PROFILE,
  ExamAssessmentSchema,
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  ExamBlueprintWorkingDraftSchema,
  QuizAssessmentSchema,
  SlideDeckSchema,
  checkExamBlueprintConformity,
  computeExamBlueprintFindingContextFingerprint,
  createWorkingDraftFromCandidate,
  newExamProfile,
  printedCourseCode,
  sectionStarts,
} from "../src/index.js";
import {
  scenarioFAssessmentFixture,
  scenarioFBlueprintFixture,
  validExtractedCandidateFixture,
} from "./fixtures/exams/index.js";
import { conformingUniformMixedQuizFixture } from "./fixtures/quizzes/index.js";
import { scenarioCConformingDeckFixture } from "./fixtures/slides/index.js";

describe("assessment presentation profile", () => {
  it("defaults to the existing print layout and isolates nested defaults", () => {
    expect(DEFAULT_PRESENTATION_PROFILE).toStrictEqual({
      paperStyle: "standard",
      includeCoverPage: false,
      confidentialityLabel: null,
      languageMode: "en",
      markNotation: "square-brackets",
      numberingStyle: "standard",
      runningChrome: {
        showPageNumbers: true,
        pageNumberStyle: "plain",
        showContinuationMarker: false,
        showCoverPageCount: false,
      },
      writeInSpace: "none",
    });
    const parsed = profile.parse({});
    expect(parsed).toStrictEqual(DEFAULT_PRESENTATION_PROFILE);
    parsed.runningChrome.showPageNumbers = false;
    expect(profile.parse({})).toStrictEqual(DEFAULT_PRESENTATION_PROFILE);
    expect(Object.isFrozen(DEFAULT_PRESENTATION_PROFILE.runningChrome)).toBe(true);
    expect(Object.isFrozen(DEFAULT_PRESENTATION_PROFILE)).toBe(true);
    expect(JSON.stringify(z.toJSONSchema(profile))).toContain("runningChrome");
  });

  it("fills partial settings and preserves text at the limits", () => {
    const confidentialityLabel = " " + "x".repeat(38) + " ";
    const headerMeta = {
      courseTitle: "y".repeat(200),
      instructions: Array<string>(20).fill("z".repeat(500)),
      secondaryInstructions: ["  Read carefully.  "],
    };
    expect(
      profile.parse({
        confidentialityLabel,
        headerMeta,
        runningChrome: { pageNumberStyle: "dashed" },
      }),
    ).toStrictEqual({
      ...DEFAULT_PRESENTATION_PROFILE,
      confidentialityLabel,
      headerMeta,
      runningChrome: { ...DEFAULT_PRESENTATION_PROFILE.runningChrome, pageNumberStyle: "dashed" },
    });
  });

  it.each([
    { unknown: true },
    { paperStyle: "custom" },
    { confidentialityLabel: "  " },
    { confidentialityLabel: "x".repeat(41) },
    { confidentialityLabel: "one\ntwo" },
    { runningChrome: { unknown: true } },
    { headerMeta: { unknown: true } },
    { headerMeta: { institution: " " } },
    { headerMeta: { courseTitle: "x".repeat(201) } },
    { headerMeta: { courseCode: "x\u0000" } },
    { headerMeta: { runningCode: "x\u2028y" } },
    { headerMeta: { instructions: ["  "] } },
    { headerMeta: { instructions: Array<string>(21).fill("x") } },
    { headerMeta: { secondaryInstructions: ["x".repeat(501)] } },
  ])("rejects invalid profile %#", (invalid) => {
    expect(profile.safeParse(invalid).success).toBe(false);
  });

  it("numbers new exams through the paper and leaves saved papers restarting in each section", () => {
    const sections = [{ items: [1, 2, 3] }, { items: [4] }, { items: [5, 6] }];
    expect(sectionStarts({ sections })).toEqual([0, 0, 0]);
    expect(sectionStarts({ sections, presentationProfile: profile.parse({}) })).toEqual([0, 0, 0]);
    const presentationProfile = newExamProfile();
    expect(presentationProfile).toStrictEqual({
      ...DEFAULT_PRESENTATION_PROFILE,
      continuousNumbering: true,
    });
    expect(sectionStarts({ sections, presentationProfile })).toEqual([0, 3, 4]);
    const restart = profile.parse({ paperStyle: "mixed-test", continuousNumbering: false });
    expect(newExamProfile(restart)).toStrictEqual(restart);
  });

  it("prints the document's course code until the author changes or clears it", () => {
    const code = (headerMeta?: object) =>
      printedCourseCode(headerMeta && profile.parse({ headerMeta }), " WEB 101 ");
    expect(code()).toBe("WEB 101");
    expect(code({ institution: "Example College" })).toBe("WEB 101");
    expect(code({ courseCode: "WEB 101 / A" })).toBe("WEB 101 / A");
    expect(code({ courseCode: null })).toBe("");
    expect(printedCourseCode(undefined, null)).toBe("");
  });

  it("accepts partial profiles on assessments and blueprints while preserving omitted fields", () => {
    for (const [schema, fixture] of [
      [ExamAssessmentSchema, scenarioFAssessmentFixture],
      [QuizAssessmentSchema, conformingUniformMixedQuizFixture],
      [ExamBlueprintCandidateSchema, validExtractedCandidateFixture],
      [ExamBlueprintSchema, scenarioFBlueprintFixture],
      [
        ExamBlueprintWorkingDraftSchema,
        createWorkingDraftFromCandidate(validExtractedCandidateFixture),
      ],
    ] as const) {
      expect(schema.parse(fixture)).toStrictEqual(fixture);
      expect(
        schema.parse({ ...fixture, presentationProfile: {} }).presentationProfile,
      ).toStrictEqual(DEFAULT_PRESENTATION_PROFILE);
    }
    expect(
      SlideDeckSchema.safeParse({ ...scenarioCConformingDeckFixture, presentationProfile: {} })
        .success,
    ).toBe(false);
  });

  it("copies the profile without changing review fingerprints or exam conformity", () => {
    const presentationProfile = profile.parse({ includeCoverPage: true, paperStyle: "mixed-test" });
    const original = createWorkingDraftFromCandidate(validExtractedCandidateFixture);
    const changed = createWorkingDraftFromCandidate({
      ...validExtractedCandidateFixture,
      presentationProfile,
    });
    expect(changed.presentationProfile).toStrictEqual(presentationProfile);
    expect(computeExamBlueprintFindingContextFingerprint(changed)).toBe(
      computeExamBlueprintFindingContextFingerprint(original),
    );
    expect(
      checkExamBlueprintConformity(scenarioFAssessmentFixture, {
        ...scenarioFBlueprintFixture,
        presentationProfile,
      }).conforms,
    ).toBe(true);
  });
});
