import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApiErrorResponseSchema,
  AssessmentPresentationProfileSchema,
  AuthUserResponseSchema,
  ExamQuestionRewriteResponseSchema,
  QuizQuestionRewriteResponseSchema,
  checkExamBlueprintConformity,
  replaceExamLeafQuestion,
  replaceQuizQuestion,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence, runAsOwner } from "../src/infrastructure/database/index.js";
import { sampleExam, sampleQuiz } from "../src/modules/editor/samples.js";
import { questionQuery } from "../src/services/ai/question-rewrite.js";
import { textParagraphs } from "../src/services/ai/operation.js";
import {
  StructuredModelError,
  type StructuredModelClient,
  type StructuredModelRequest,
} from "../src/services/ai/structured-model.js";
import { createAuthService, type AuthService } from "../src/services/auth.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { testAuth } from "./helpers/auth.js";

const host = "127.0.0.1:3000";
const headers = { host, origin: "http://" + host, "content-type": "application/json" };
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function workspace(generate?: StructuredModelClient["generate"], timeoutMs?: number) {
  const root = mkdtempSync(join(tmpdir(), "pf-rewrite-"));
  const local = openLocalPersistence(root, ".data");
  cleanup.push(() => {
    local.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { sources, assessments } = local.repositories;
  const env = parseEnv({
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: "3000",
    ...(generate && {
      AI_PROVIDER: "openai-compatible",
      AI_BASE_URL: "http://127.0.0.1:8000/v1",
      AI_MODEL: "test-model",
    }),
  });
  const rewriteModel: StructuredModelClient | undefined = generate && {
    provider: "openai-compatible",
    modelId: "test-model",
    generate,
  };
  const deps = { sources, assessments, rewriteModel, timeoutMs };
  const auth = testAuth(local.repositories);
  const makeApp = (authService: AuthService) =>
    createApp(env, { auth: authService, exam: deps, quiz: deps });
  const app = makeApp(auth);
  const quiz = sampleQuiz();
  const exam = sampleExam();
  exam.presentationProfile = AssessmentPresentationProfileSchema.parse({
    headerMeta: { institution: "Pine University" },
  });
  const group = exam.sections[0]!.items[0]!;
  if (group.kind !== "group") throw new Error("Expected group");
  const nested = group.children[1]!;
  if (nested.kind !== "group") throw new Error("Expected subgroup");
  const [slope, tangent] = nested.children;
  const mcq = quiz.questions[0]!;
  const source: SourceDocument = {
    id: randomUUID(),
    fileName: "lesson.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: ["Solve for x.", "Unselected text"].map((text, i) => ({
      id: randomUUID(),
      text,
      locator: { kind: "pdf-page", pageNumber: i + 1 },
    })),
  };
  mcq.sourceReferences = [{ documentId: source.id, segmentId: source.segments[0]!.id }];
  auth.asOwner(() => {
    sources.save(source);
    assessments.create(quiz);
    assessments.create(exam);
  });
  const path = (assessmentId = quiz.id, questionId = mcq.id, kind = "quizzes") =>
    "/api/v1/" + kind + "/assessments/" + assessmentId + "/questions/" + questionId + "/rewrite";
  const post = (
    url = path(),
    data: unknown = { instruction: "Make this clearer" },
    init: RequestInit = {},
  ) => app.request(url, { method: "POST", headers, body: JSON.stringify(data), ...init });
  return {
    post,
    path,
    quiz,
    exam,
    mcq,
    group,
    slope: slope!,
    tangent: tangent!,
    sources,
    assessments,
    source,
    asOwner: auth.asOwner,
    makeApp,
    repositories: local.repositories,
  };
}

const instruction = "Make this harder and use a hospital scenario with more marking detail";

it("previews every mock quiz shape deterministically, preserving math and grading", async () => {
  const { post, path, quiz, assessments, asOwner } = workspace();
  const short = quiz.questions[3]!;
  if (short.kind !== "shortAnswer") throw new Error("Expected short answer");
  quiz.questions.push({
    ...short,
    id: randomUUID(),
    prompt: textParagraphs("Define a variable."),
    answer: { mode: "modelAnswer", modelAnswer: textParagraphs("A symbol for a value.") },
  });
  asOwner(() => assessments.save(quiz));
  for (const original of quiz.questions) {
    const url = path(quiz.id, original.id.toUpperCase());
    const response = await post(url, { instruction });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const preview = QuizQuestionRewriteResponseSchema.parse(await response.json());
    expect(preview).toMatchObject({
      provider: "mock",
      modelId: "paperforge-mock-rewrite",
      originalQuestion: original,
    });
    const proposed = preview.proposedQuestion;
    expect(JSON.stringify(proposed)).toContain("hospital");
    expect(JSON.stringify(proposed)).not.toContain(instruction);
    expect(replaceQuizQuestion(quiz, original.id, proposed).ok).toBe(true);
    if (proposed.kind === "mcq") {
      expect(proposed.options.some((option) => option.id === proposed.correctOptionId)).toBe(true);
      expect(JSON.stringify(proposed.prompt)).toContain("2x+1=9");
    }
    expect(await (await post(url, { instruction })).json()).toEqual(preview);
  }
  expect(assessments.get(quiz.id)).toEqual(quiz);
});

it("uses different teaching cues for an easier, shorter or scenario-based prompt", async () => {
  const { post, path, exam, slope } = workspace();
  const url = path(exam.id, slope.id, "exams");
  for (const [instruction, expected] of [
    ["Make it easier", "Find the derivative first"],
    ["Make it shorter", "Find the slope at x = 2."],
    ["Use a hospital scenario", "hospital uses the given function"],
  ] as const) {
    const response = await post(url, { instruction });
    expect(response.status).toBe(200);
    const preview = ExamQuestionRewriteResponseSchema.parse(await response.json());
    expect(JSON.stringify(preview.proposedQuestion.prompt)).toContain(expected);
  }
});

it("uses the requested mock difficulty even when the instruction conflicts", async () => {
  const { post, path, exam, slope } = workspace();
  const url = path(exam.id, slope.id, "exams");
  for (const [targetDifficulty, instruction, expected] of [
    ["easy", "Make it harder", "Find the derivative first"],
    ["medium", "Make it harder", "Show how you reached your answer."],
    ["hard", "Make it easier", "Justify your reasoning"],
  ] as const) {
    const response = await post(url, { instruction, targetDifficulty });
    const { proposedQuestion } = ExamQuestionRewriteResponseSchema.parse(await response.json());
    expect(proposedQuestion.difficulty).toBe(targetDifficulty);
    expect(proposedQuestion.cognitiveLevel).toBe(slope.cognitiveLevel);
    const prompt = JSON.stringify(proposedQuestion.prompt);
    expect(prompt).toContain(expected);
    if (targetDifficulty !== "easy")
      expect(prompt).not.toMatch(/derivative first|one step at a time/);
    if (targetDifficulty !== "hard") expect(prompt).not.toContain("Justify your reasoning");
  }
});

it("combines each Bloom cue with the requested quiz difficulty and scenario", async () => {
  const { post, mcq } = workspace();
  for (const [targetCognitiveLevel, cue] of [
    ["remember", "Recall"],
    ["understand", "Restate"],
    ["apply", "Apply"],
    ["analyze", "Identify the parts"],
    ["evaluate", "Judge"],
    ["create", "Devise"],
  ]) {
    const response = await post(undefined, {
      instruction: "Make it easier with a hospital scenario",
      targetDifficulty: "hard",
      targetCognitiveLevel,
    });
    const preview = QuizQuestionRewriteResponseSchema.parse(await response.json());
    expect(preview.originalQuestion).toEqual(mcq);
    expect(preview.proposedQuestion).toMatchObject({
      difficulty: "hard",
      cognitiveLevel: targetCognitiveLevel,
    });
    const prompt = JSON.stringify(preview.proposedQuestion);
    expect(prompt).toContain(cue);
    expect(prompt).toContain("hospital");
    expect(prompt).toContain("Check that your answer accounts for everyone");
    expect(prompt).not.toContain("Eliminate the choices");
  }
});

it("rewrites nested descriptive and criteria leaves and refuses a group", async () => {
  const { post, path, exam, group, slope, tangent, assessments } = workspace();
  for (const leaf of [slope, tangent]) {
    const response = await post(path(exam.id, leaf.id, "exams"), { instruction });
    expect(response.status).toBe(200);
    const preview = ExamQuestionRewriteResponseSchema.parse(await response.json());
    expect(preview.originalQuestion).toEqual(leaf);
    expect(preview.proposedQuestion.marking).not.toEqual(leaf.marking);
    expect(preview.proposedQuestion.marking.modelAnswer.blocks).toEqual(
      expect.arrayContaining(leaf.marking.modelAnswer.blocks),
    );
    expect(preview.proposedQuestion.prompt).not.toEqual(leaf.prompt);
  }
  const refused = await post(path(exam.id, group.id, "exams"));
  expect(refused.status).toBe(422);
  expect(ApiErrorResponseSchema.parse(await refused.json()).error.message).toContain(
    "sub-question",
  );
  expect(assessments.get(exam.id)).toEqual(exam);
});

function successful(request: StructuredModelRequest) {
  const { wording } = JSON.parse(request.userText).untrustedData;
  return {
    text: JSON.stringify({
      wording: { ...wording, prompt_0: "Find the solution to " },
      correctOptionIndex: 0,
      correctAnswer: true,
      acceptedAnswers: ["zero"],
      id: randomUUID(),
      sourceReferences: [],
      kind: "group",
      marksHundredths: 999,
      difficulty: "hard",
      cognitiveLevel: "analyze",
    }),
  };
}

it("retries a labels-only exam proposal and saves the edited leaf with its original slot", async () => {
  const generate = vi.fn(async (request: StructuredModelRequest) => {
    const { wording } = JSON.parse(request.userText).untrustedData;
    if (request.systemInstruction.includes("invalid or unchanged")) {
      wording.prompt_0 =
        "Compare how a stack and a queue order removals and explain the cost of each operation.";
    }
    return { text: JSON.stringify({ wording, difficulty: "medium", cognitiveLevel: "apply" }) };
  });
  const { post, path, assessments, asOwner } = workspace(generate);
  const { assessment, blueprint } = createServiceFixtures().exam;
  const leaf = assessment.sections[0]!.items[0]!;
  asOwner(() => assessments.create(assessment));
  const targets = { targetDifficulty: "hard", targetCognitiveLevel: "analyze" };
  const response = await post(path(assessment.id, leaf.id, "exams"), {
    instruction: "Rewrite this question",
    ...targets,
  });
  expect(response.status).toBe(200);
  expect(generate).toHaveBeenCalledTimes(2);
  const request = generate.mock.calls[0]![0];
  const payload = JSON.parse(request.userText);
  expect(payload).toMatchObject({ educatorInstruction: "Rewrite this question", ...targets });
  expect(payload.untrustedData).not.toHaveProperty("targetDifficulty");
  expect(payload.untrustedData).not.toHaveProperty("targetCognitiveLevel");
  expect(request.systemInstruction).toContain("Difficulty (challenge) — hard.");
  expect(request.systemInstruction).toContain("Bloom level (thinking skill) — analyze.");
  expect(request.systemInstruction).toContain("few hints");
  expect(request.systemInstruction).toContain("identify how they relate");
  expect(request.systemInstruction).toContain("target wins");
  const preview = ExamQuestionRewriteResponseSchema.parse(await response.json());
  expect(preview.originalQuestion).toEqual(leaf);
  expect(preview.proposedQuestion).toMatchObject({
    difficulty: "hard",
    cognitiveLevel: "analyze",
    blueprintSlotId: leaf.blueprintSlotId,
  });
  const revised = replaceExamLeafQuestion(assessment, leaf.id, preview.proposedQuestion);
  if (!revised.ok) throw new Error("Expected a valid edited assessment");
  expect(
    checkExamBlueprintConformity(revised.assessment, blueprint).issues.map((i) => i.code),
  ).toEqual(["COGNITIVE_LEVEL_MISMATCH", "DIFFICULTY_MISMATCH"]);
  asOwner(() => assessments.save(revised.assessment));
  expect(assessments.get(assessment.id)).toEqual(revised.assessment);
});

it("changes just the requested quiz label and ignores model-supplied levels", async () => {
  const generate = vi.fn(async (r: StructuredModelRequest) => successful(r));
  const { post, mcq } = workspace(generate);
  const response = await post(undefined, {
    instruction: "Rewrite this",
    targetCognitiveLevel: "apply",
  });
  const preview = QuizQuestionRewriteResponseSchema.parse(await response.json());
  expect(preview.proposedQuestion).toMatchObject({
    cognitiveLevel: "apply",
    difficulty: mcq.difficulty,
  });
  const request = generate.mock.calls[0]![0];
  expect(JSON.parse(request.userText)).not.toHaveProperty("targetDifficulty");
  expect(request.systemInstruction).toContain("use a rule in a new example");
  expect(request.systemInstruction).not.toContain("Difficulty (challenge)");
});

it("repairs invalid JSON once and only applies permitted model edits to an MCQ", async () => {
  const generate = vi
    .fn(async (r: StructuredModelRequest) => successful(r))
    .mockResolvedValueOnce({ text: "{" });
  const { post, quiz, mcq, assessments } = workspace(generate);
  const response = await post();
  expect(response.status).toBe(200);
  const preview = QuizQuestionRewriteResponseSchema.parse(await response.json());
  expect(preview).toMatchObject({ provider: "openai-compatible", modelId: "test-model" });
  expect(preview.proposedQuestion).toEqual({
    ...mcq,
    prompt: {
      blocks: [
        {
          type: "paragraph",
          inlines: [
            { type: "text", text: "Find the solution to " },
            { type: "inlineMath", latex: "2x+1=9" },
          ],
        },
      ],
    },
  });
  expect(generate).toHaveBeenCalledTimes(2);
  const request = generate.mock.calls[0]![0];
  expect(request.jsonSchema).toMatchObject({ properties: { correctOptionIndex: { maximum: 2 } } });
  expect(request.systemInstruction).not.toContain("Solve for x.");
  expect(JSON.parse(request.userText)).toMatchObject({
    educatorInstruction: "Make this clearer",
    untrustedData: { evidence: ["Solve for x."] },
  });
  expect(assessments.get(quiz.id)).toEqual(quiz);
});

it("retries when only the line endings in code changed", async () => {
  const generate = vi.fn(async (request: StructuredModelRequest) => {
    const { wording } = JSON.parse(request.userText).untrustedData;
    wording.promptCode_0 = request.systemInstruction.includes("invalid or unchanged")
      ? "if x:\n  return 2"
      : "if x:\r\n  return 1";
    return { text: JSON.stringify({ wording }) };
  });
  const { post, path, exam, slope, assessments, asOwner } = workspace(generate);
  slope.prompt = { blocks: [{ type: "codeBlock", text: "if x:\n  return 1" }] };
  asOwner(() => assessments.save(exam));
  const response = await post(path(exam.id, slope.id, "exams"));
  const preview = ExamQuestionRewriteResponseSchema.parse(await response.json());
  expect(generate).toHaveBeenCalledTimes(2);
  expect(questionQuery(preview.proposedQuestion)).toBe("if x:\n  return 2");
});

it("rewrites literal code, adds a fenced answer and retries from the original after invalid code", async () => {
  const text = "if (x < 3) {\n\treturn x;\n}";
  const { post, path, exam, slope, assessments, asOwner } = workspace(async (request) => {
    const { wording } = JSON.parse(request.userText).untrustedData;
    expect(wording.promptCode_0).toBe("return 1;");
    wording.promptCode_0 = text;
    wording.modelAnswer_1 = request.systemInstruction.includes("invalid or unchanged")
      ? "Example\n```\n" + text + "\n```"
      : "```\n  \n```";
    return { text: JSON.stringify({ wording }) };
  });
  slope.prompt = { blocks: [{ type: "codeBlock", text: "return 1;" }] };
  slope.marking.modelAnswer = textParagraphs("One.");
  asOwner(() => assessments.save(exam));
  const response = await post(path(exam.id, slope.id, "exams"));
  const { originalQuestion, proposedQuestion } = ExamQuestionRewriteResponseSchema.parse(
    await response.json(),
  );
  expect(originalQuestion).toEqual(slope);
  expect(questionQuery(proposedQuestion)).toBe(text);
  expect(proposedQuestion.marking.modelAnswer.blocks).toEqual([
    ...textParagraphs("Example").blocks,
    { type: "codeBlock", text },
  ]);
  expect(proposedQuestion.marksHundredths).toBe(slope.marksHundredths);
});

it("preserves the exam rubric, marks and equation when a model tries to change structure", async () => {
  const { post, path, exam, tangent } = workspace(async (request) => {
    expect(request.userText).not.toContain("Pine University");
    const { wording } = JSON.parse(request.userText).untrustedData;
    return {
      text: JSON.stringify({
        wording: { ...wording, prompt_0: "Determine the equation of the tangent line." },
        id: randomUUID(),
        marksHundredths: 10,
        marking: {},
        blueprintSlotId: randomUUID(),
        sourceReferences: [{ documentId: randomUUID() }],
      }),
    };
  });
  const response = await post(path(exam.id, tangent.id, "exams"));
  expect(response.status).toBe(200);
  const preview = ExamQuestionRewriteResponseSchema.parse(await response.json());
  const revised = replaceExamLeafQuestion(exam, tangent.id, preview.proposedQuestion);
  expect(revised).toMatchObject({
    ok: true,
    assessment: { presentationProfile: exam.presentationProfile },
  });
  expect(preview.proposedQuestion).toEqual({
    ...tangent,
    prompt: textParagraphs("Determine the equation of the tangent line."),
  });
});

it("asks for the answer fields appropriate to each quiz kind and validates exact matching locally", async () => {
  const generate = vi.fn(async (request: StructuredModelRequest) => {
    const { wording } = JSON.parse(request.userText).untrustedData;
    const key = Object.keys(wording)[0]!;
    return {
      text: JSON.stringify({
        wording: { ...wording, [key]: "Consider this. " + wording[key] },
        correctAnswer: true,
        acceptedAnswers: ["A", "a"],
      }),
    };
  });
  const { post, path, quiz } = workspace(generate);
  for (const q of quiz.questions.slice(1)) {
    const response = await post(path(quiz.id, q.id));
    const field = q.kind === "trueFalse" ? "correctAnswer" : "acceptedAnswers";
    expect(generate.mock.calls.at(-1)![0].jsonSchema.required).toContain(field);
    // The blank is case-insensitive and rejects duplicate answers. The exact short answer is case-sensitive.
    expect(response.status).toBe(q.kind === "fillInBlank" ? 502 : 200);
  }
});

it("rejects two invalid option indices without saving or exposing model output", async () => {
  const generate = vi.fn(async (r: StructuredModelRequest) => ({
    text: JSON.stringify({
      ...JSON.parse(successful(r).text),
      correctOptionIndex: 90,
      diagnostic: "private response",
    }),
  }));
  const { post, assessments, quiz } = workspace(generate);
  const response = await post();
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("private response");
  expect(generate).toHaveBeenCalledTimes(2);
  expect(assessments.get(quiz.id)).toEqual(quiz);
});

it("bounds default evidence, tolerates stale references and replaces defaults with explicit sources", async () => {
  const generate = vi.fn(async (r: StructuredModelRequest) => successful(r));
  const { post, quiz, mcq, source, sources, assessments, asOwner } = workspace(generate);
  const other = {
    ...source,
    id: randomUUID(),
    segments: [{ id: randomUUID(), text: "x".repeat(90000) }],
  };
  mcq.sourceReferences = [{ documentId: randomUUID() }, { documentId: other.id }];
  asOwner(() => {
    sources.save(other);
    assessments.save(quiz);
  });
  expect((await post()).status).toBe(200);
  expect((await post(undefined, { instruction, selectedSourceIds: [source.id] })).status).toBe(200);
  mcq.sourceReferences = [{ documentId: randomUUID() }];
  asOwner(() => assessments.save(quiz));
  expect((await post()).status).toBe(200);
  expect(generate.mock.calls.map(([r]) => JSON.parse(r.userText).untrustedData.evidence)).toEqual([
    Array<string>(40).fill("x".repeat(1500)),
    ["Solve for x.", "Unselected text"],
    [],
  ]);
});

it("rejects invalid input, unknown or wrong-kind resources and empty explicit evidence before dispatch", async () => {
  const generate = vi.fn(async (r: StructuredModelRequest) => successful(r));
  const { post, path, exam, sources, source, asOwner } = workspace(generate);
  const unusable = {
    ...source,
    id: randomUUID(),
    status: "unusable" as const,
    segments: [],
    warnings: [{ code: "NO_USABLE_TEXT" as const, message: "Nothing readable" }],
  };
  asOwner(() => sources.save(unusable));
  for (const [response, status] of [
    [await post(path("bad")), 400],
    [await post(path(undefined, "bad")), 400],
    [await post(path(randomUUID())), 404],
    [await post(path(exam.id)), 404],
    [await post(path(undefined, randomUUID())), 404],
    [await post(undefined, { instruction: "  " }), 400],
    [await post(undefined, { instruction, targetDifficulty: "advanced" }), 400],
    [await post(undefined, { instruction, targetCognitiveLevel: "easy" }), 400],
    [await post(undefined, { instruction: "a".repeat(17000) }), 413],
    [await post(undefined, { instruction, selectedSourceIds: [randomUUID()] }), 404],
    [await post(undefined, { instruction, selectedSourceIds: [unusable.id] }), 422],
    [await post(undefined, undefined, { headers: { ...headers, host: "example.org" } }), 403],
    [
      await post(undefined, undefined, { headers: { ...headers, origin: "https://example.org" } }),
      403,
    ],
    [await post(undefined, undefined, { headers: { host, "sec-fetch-site": "same-origin" } }), 403],
  ] as const) {
    expect(response.status).toBe(status);
    ApiErrorResponseSchema.parse(await response.json());
  }
  expect(generate).not.toHaveBeenCalled();
});

it("requires a session and hides assessments and selected sources owned by another educator", async () => {
  const { makeApp, repositories, quiz, exam, mcq, slope, source, path } = workspace();
  const app = makeApp(createAuthService(repositories));
  const registration = await app.request("/api/v1/auth/register", {
    method: "POST",
    headers,
    body: JSON.stringify({
      email: "other-educator@example.test",
      displayName: "Other Educator",
      password: "TestPass",
    }),
  });
  expect(registration.status).toBe(201);
  const { user } = AuthUserResponseSchema.parse(await registration.json());
  const [cookie] = registration.headers.getSetCookie()[0]?.split(";") ?? [];
  expect(cookie).toMatch(/^pf_session=/);
  const ownQuiz = {
    ...quiz,
    id: randomUUID(),
    questions: quiz.questions.map((question) => ({ ...question, sourceReferences: [] })),
  };
  const ownExam = { ...exam, id: randomUUID() };
  runAsOwner(user.id, () => {
    repositories.assessments.create(ownQuiz);
    repositories.assessments.create(ownExam);
  });

  const post = (url: string, session?: string, selectedSourceIds?: string[]) =>
    app.request(url, {
      method: "POST",
      headers: session ? { ...headers, cookie: session } : headers,
      body: JSON.stringify({ instruction, selectedSourceIds }),
    });
  for (const [foreignPath, ownPath] of [
    [path(quiz.id, mcq.id), path(ownQuiz.id, mcq.id)],
    [path(exam.id, slope.id, "exams"), path(ownExam.id, slope.id, "exams")],
  ] as const) {
    expect((await post(ownPath)).status).toBe(401);
    expect((await post(foreignPath, cookie)).status).toBe(404);
    expect((await post(ownPath, cookie)).status).toBe(200);
    const rejectedSource = await post(ownPath, cookie, [source.id]);
    expect(rejectedSource.status).toBe(404);
    expect(ApiErrorResponseSchema.parse(await rejectedSource.json()).error.message).toContain(
      "selected source",
    );
  }
});

it.each([
  ["network", 503],
  ["timeout", 408],
] as const)("maps model %s without a retry", async (reason, status) => {
  const generate = vi.fn(async () => {
    throw new StructuredModelError(reason);
  });
  expect((await workspace(generate).post()).status).toBe(status);
  expect(generate).toHaveBeenCalledTimes(1);
});

it.each(["disconnect", "deadline"])("propagates %s to the active model request", async (mode) => {
  const controller = new AbortController();
  const generate = vi.fn(
    ({ signal }: StructuredModelRequest) =>
      new Promise<never>((_, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
        if (mode === "disconnect") controller.abort();
      }),
  );
  const { post } = workspace(generate, mode === "deadline" ? 50 : 1000);
  const response = await post(undefined, undefined, { signal: controller.signal });
  expect(response.status).toBe(408);
  expect(generate).toHaveBeenCalledTimes(1);
});

it("keeps a draft's selected lines even if a legacy question references the whole source", async () => {
  const generate = vi.fn(async (r: StructuredModelRequest) => successful(r));
  const { post, quiz, mcq, source, asOwner, assessments } = workspace(generate);
  quiz.sourceReferences = mcq.sourceReferences;
  mcq.sourceReferences = [{ documentId: source.id }];
  asOwner(() => assessments.save(quiz));
  expect((await post()).status).toBe(200);
  expect(JSON.parse(generate.mock.calls[0]![0].userText).untrustedData.evidence).toEqual([
    "Solve for x.",
  ]);
});
