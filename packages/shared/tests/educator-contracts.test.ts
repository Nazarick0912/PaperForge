import { describe, expect, it } from "vitest";
import {
  AdminUserUpdateSchema,
  AssessmentSummarySchema,
  CourseUpdateSchema,
  DocumentMetadataUpdateSchema,
  LoginRequestSchema,
  NewPasswordSchema,
  QuestionRewriteRequestSchema,
  RegisterRequestSchema,
  SourceListSchema,
  SourceMetadataUpdateSchema,
} from "../src/index.js";

const id = "abcdef00-1111-4111-8111-111111111111";
const otherId = "abcdef00-2222-4222-8222-222222222222";

describe("account requests", () => {
  it("strips client-supplied roles and normalises email addresses", () => {
    const credentials = { email: "  Teacher@Example.COM  ", password: " test-pass " };

    expect(
      RegisterRequestSchema.parse({ ...credentials, displayName: " Teacher ", role: "admin" }),
    ).toEqual({
      email: "teacher@example.com",
      password: credentials.password,
      displayName: "Teacher",
    });
    expect(LoginRequestSchema.parse(credentials)).toEqual({
      email: "teacher@example.com",
      password: credentials.password,
    });
    expect(LoginRequestSchema.safeParse({ ...credentials, role: "admin" }).success).toBe(false);
  });

  it.each([
    [7, false],
    [8, true],
    [128, true],
    [129, false],
  ])("validates a new password of length %i", (length, valid) => {
    expect(NewPasswordSchema.safeParse("x".repeat(length)).success).toBe(valid);
  });
});

describe("metadata updates", () => {
  it.each([
    ["admin", AdminUserUpdateSchema, { disabled: false }],
    ["course", CourseUpdateSchema, { description: "" }],
    ["document", DocumentMetadataUpdateSchema, { courseCode: null }],
    ["source", SourceMetadataUpdateSchema, { category: null }],
  ] as const)("requires at least one recognised %s field for PATCH", (_name, schema, update) => {
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ ...update, unknown: true }).success).toBe(false);
    expect(schema.parse(update)).toEqual(update);
  });
});

it.each([
  {},
  { targetDifficulty: "medium" },
  { targetCognitiveLevel: "create" },
  { targetDifficulty: "hard", targetCognitiveLevel: "analyze" },
])("accepts independent rewrite targets %j", (targets) => {
  const request = { instruction: "Rewrite this question", ...targets };
  expect(QuestionRewriteRequestSchema.parse(request)).toEqual(request);
});

it.each([
  { targetDifficulty: "balanced" },
  { targetCognitiveLevel: "hard" },
  { targetDifficulty: null },
  { targetCognitiveLevel: "Analyze" },
])("rejects invalid rewrite targets %j", (targets) => {
  expect(
    QuestionRewriteRequestSchema.safeParse({ instruction: "Rewrite", ...targets }).success,
  ).toBe(false);
});

it("rejects case-insensitive duplicate source IDs in a question rewrite request", () => {
  expect(
    QuestionRewriteRequestSchema.safeParse({
      instruction: "Simplify the question",
      selectedSourceIds: [id, id.toUpperCase()],
    }).success,
  ).toBe(false);
  expect(
    QuestionRewriteRequestSchema.parse({
      instruction: " Simplify the question ",
      selectedSourceIds: [id.toUpperCase(), otherId],
    }),
  ).toEqual({
    instruction: "Simplify the question",
    selectedSourceIds: [id.toUpperCase(), otherId],
  });
});

it("accepts source-list payloads with or without document metadata", () => {
  const source = {
    id,
    fileName: "lesson.pdf",
    format: "pdf",
    status: "partial",
    segmentCount: 3,
    warningCount: 1,
    retainedVisualCount: 0,
    unresolvedVisualCount: 0,
  };
  const page = { sources: [source], nextCursor: id };
  const pageWithMetadata = {
    sources: [
      {
        ...source,
        title: "Lesson notes",
        courseCode: "CAT304",
        category: null,
        draftStatus: "draft",
        createdAt: null,
        updatedAt: "2026-12-23T00:00:00.000Z",
      },
    ],
  };

  expect(SourceListSchema.parse(page)).toEqual(page);
  expect(SourceListSchema.parse(pageWithMetadata)).toEqual(pageWithMetadata);
});

it("accepts assessment summaries with or without document metadata", () => {
  const summary = {
    id,
    title: "Practice quiz",
    kind: "quiz",
    course: null,
    subject: null,
    createdAt: null,
    updatedAt: null,
    totalMarks: 5,
    questionCount: 5,
  };
  const summaryWithMetadata = { ...summary, courseCode: null, status: "ready" };

  expect(AssessmentSummarySchema.parse(summary)).toEqual(summary);
  expect(AssessmentSummarySchema.parse(summaryWithMetadata)).toEqual(summaryWithMetadata);
});
