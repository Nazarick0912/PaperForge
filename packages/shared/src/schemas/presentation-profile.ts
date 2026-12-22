import { z } from "zod";

const singleLine = z
  .string()
  .regex(/\S/)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u);
const headerText = singleLine.max(200).optional();
const instructions = z.array(z.string().max(500).regex(/\S/)).max(20).optional();

const runningChrome = z.strictObject({
  showPageNumbers: z.boolean().default(true),
  pageNumberStyle: z.enum(["plain", "dashed"]).default("plain"),
  showContinuationMarker: z.boolean().default(false),
  showCoverPageCount: z.boolean().default(false),
});

export const AssessmentPresentationProfileSchema = z.strictObject({
  paperStyle: z
    .enum(["standard", "formal-examination", "mixed-test", "objective-test"])
    .default("standard"),
  includeCoverPage: z.boolean().default(false),
  confidentialityLabel: singleLine.max(40).nullable().default(null),
  languageMode: z.enum(["en", "bilingual-en-ms"]).default("en"),
  markNotation: z
    .enum(["parentheses-marks", "fraction-total", "square-brackets"])
    .default("square-brackets"),
  numberingStyle: z.enum(["standard", "academic-nested"]).default("standard"),
  runningChrome: runningChrome.default(() => runningChrome.parse({})),
  writeInSpace: z.enum(["none", "compact", "ruled"]).default("none"),
  headerMeta: z
    .strictObject({
      institution: headerText,
      facultyOrSchool: headerText,
      academicSession: headerText,
      courseCode: headerText,
      courseTitle: headerText,
      durationLabel: headerText,
      secondaryDurationLabel: headerText,
      runningCode: headerText,
      instructions,
      secondaryInstructions: instructions,
    })
    .optional(),
});

export type AssessmentPresentationProfile = z.infer<typeof AssessmentPresentationProfileSchema>;

export const DEFAULT_PRESENTATION_PROFILE = Object.freeze(
  AssessmentPresentationProfileSchema.parse({}),
);
Object.freeze(DEFAULT_PRESENTATION_PROFILE.runningChrome);
