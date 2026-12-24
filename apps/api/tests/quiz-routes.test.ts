import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ApiErrorResponseSchema,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  checkQuizGenerationConformity,
  type ApiErrorCode,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { AppEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createQuizDraftGenerator } from "../src/modules/quiz/generate-quiz-draft.js";
import {
  createQuizAiGeneration,
  type QuizAiProvider,
} from "../src/modules/quiz/quiz-ai-generation.js";
import { buildQuizAiPrompt } from "../src/modules/quiz/quiz-ai-prompt.js";
import type { QuizAiProviderResponse } from "../src/modules/quiz/quiz-ai-response.js";
import type { QuizRouteDependencies } from "../src/modules/quiz/routes.js";
import { resolveInstructionalContext } from "../src/services/ai/evidence.js";
import type { QuizGenerationService } from "../src/services/ai/index.js";
import { ServiceError, type ServiceErrorCode } from "../src/services/errors.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

const endpoint = "/api/v1/quizzes/generate";

const env: AppEnv = {
  HOST: "127.0.0.1",
  PORT: 3000,
  NODE_ENV: "test",
};

const headers = {
  host: "127.0.0.1:3000",
  origin: "http://127.0.0.1:3000",
  "content-type": "application/json",
  "X-PaperForge-Intent": "quiz-generation",
};

const fixtures = createServiceFixtures();
const notes = fixtures.sources.instructional;

const reference = {
  documentId: notes.id,
  segmentId: notes.segments[0]!.id,
};

const config = QuizGenerationConfigSchema.parse({
  title: "Data structures practice",
  sourceReferences: [reference],
  questionCounts: {
    mcq: 1,
    trueFalse: 2,
    fillInBlank: 1,
    shortAnswer: 2,
  },
  cognitiveLevels: ["remember", "understand"],
  defaultMarksHundredths: 200,
});

let root: string;
let local: ReturnType<typeof openLocalPersistence>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-quiz-routes-"));
  local = openLocalPersistence(root);

  asTestOwner(local, () => {
    local.repositories.sources.save(notes);
    local.repositories.sources.save(fixtures.sources.unusableScan);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  local.close();
  rmSync(root, { recursive: true, force: true });
});

function makeApp(overrides: Partial<QuizRouteDependencies> = {}, nodeEnv = env.NODE_ENV) {
  return createApp(
    { ...env, NODE_ENV: nodeEnv },
    {
      auth: testAuth(local.repositories),
      quiz: {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
        ...overrides,
      },
    },
  );
}

function post(
  app: ReturnType<typeof createApp>,
  body = JSON.stringify(config),
  requestHeaders: NonNullable<RequestInit["headers"]> = headers,
  signal?: AbortSignal,
) {
  return app.request(
    new Request(`http://127.0.0.1:3000${endpoint}`, {
      method: "POST",
      headers: requestHeaders,
      body,
      signal,
    }),
  );
}

async function expectError(response: Response, status: number, code: ApiErrorCode) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");

  const { error } = ApiErrorResponseSchema.parse(await response.json());

  expect(error.code).toBe(code);

  return error;
}

describe("POST /api/v1/quizzes/generate", () => {
  it("keeps the endpoint unavailable without quiz dependencies", async () => {
    const response = await post(createApp(env, { auth: testAuth() }));

    expect(response.status).toBe(404);
    expect(ApiErrorResponseSchema.parse(await response.json()).error.code).toBe("NOT_FOUND");
  });

  it("generates and durably persists a quiz with all question formats alongside Exam and Editor routes", async () => {
    const app = createApp(env, {
      auth: testAuth(local.repositories),
      quiz: {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      exam: {
        sources: local.repositories.sources,
        blueprintLifecycle: local.repositories.examBlueprintLifecycle,
      },
      assessments: {
        repository: local.repositories.assessments,
        privateDir: path.join(root, ".data"),
      },
    });

    const response = await post(app);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const quiz = QuizAssessmentSchema.parse(await response.json());

    expect(checkQuizGenerationConformity(quiz, config).conforms).toBe(true);
    expect(quiz.title).toBe("[Deterministic mock] Data structures practice");

    expect(quiz.questions.map((q) => q.kind)).toEqual([
      "mcq",
      "trueFalse",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
    ]);

    expect(quiz.questions[4]).toMatchObject({
      answer: { mode: "exact" },
    });

    expect(quiz.questions[5]).toMatchObject({
      answer: { mode: "modelAnswer" },
    });

    expect(quiz.sourceReferences).toEqual([reference]);

    for (const question of quiz.questions) {
      expect(question.sourceReferences).toEqual([reference]);
    }

    expect(asTestOwner(local, () => local.repositories.assessments.get(quiz.id))).toStrictEqual(
      quiz,
    );

    const editorResponse = await app.request(`/api/v1/assessments/${quiz.id}`, {
      headers: { host: headers.host },
    });
    expect(editorResponse.status).toBe(200);
    expect(QuizAssessmentSchema.parse(await editorResponse.json())).toStrictEqual(quiz);

    const exam = await app.request("/api/v1/exams/blueprints", { headers });

    expect(exam.status).toBe(200);
    expect(await exam.json()).toEqual({ blueprints: [] });
  });

  it.each([
    { ...config, title: "" },
    { ...config, questionCounts: { mcq: 0 } },
    { ...config, sourceReferences: [] },
  ])("rejects invalid configuration before reading sources", async (invalid) => {
    const get = vi.fn(local.repositories.sources.get);

    await expectError(
      await post(makeApp({ sources: { get } }), JSON.stringify(invalid)),
      400,
      "VALIDATION_ERROR",
    );

    expect(get).not.toHaveBeenCalled();
  });

  it("rejects a schema-valid request exceeding the generation count limit", async () => {
    await expectError(
      await post(
        makeApp(),
        JSON.stringify({
          ...config,
          questionCounts: { mcq: 65 },
        }),
      ),
      400,
      "VALIDATION_ERROR",
    );
  });

  it.each([
    { documentId: randomUUID() },
    { documentId: notes.id, segmentId: randomUUID() },
    { documentId: fixtures.sources.unusableScan.id },
  ])("rejects missing or unusable evidence", async (invalidReference) => {
    await expectError(
      await post(
        makeApp(),
        JSON.stringify({
          ...config,
          sourceReferences: [invalidReference],
        }),
      ),
      422,
      "HTTP_ERROR",
    );
  });

  it.each(["segment count", "text length"])("accepts large selections by %s", async (limit) => {
    const source: SourceDocument = {
      ...notes,
      id: randomUUID(),
      segments:
        limit === "segment count"
          ? Array.from({ length: 900 }, () => ({
              id: randomUUID(),
              text: "Synthetic instructional text.",
            }))
          : [
              {
                id: randomUUID(),
                text: "Evidence for students. ".repeat(1_100),
              },
            ],
    };

    asTestOwner(local, () => local.repositories.sources.save(source));

    const sourceReferences =
      limit === "segment count"
        ? source.segments.map(({ id }) => ({ documentId: source.id, segmentId: id }))
        : [{ documentId: source.id }];
    const body = JSON.stringify({ ...config, sourceReferences });
    if (limit === "segment count") expect(Buffer.byteLength(body)).toBeGreaterThan(64 * 1024);
    const response = await post(makeApp(), body);
    expect(response.status).toBe(200);
    expect(response.headers.get("X-PaperForge-Coverage")).toBe("[[1,1]]");
  });

  it("rejects malformed JSON", async () => {
    await expectError(await post(makeApp(), "{invalid"), 400, "INVALID_JSON");
  });

  it("rejects an unsupported content type", async () => {
    await expectError(
      await post(makeApp(), JSON.stringify(config), {
        ...headers,
        "content-type": "text/plain",
      }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("rejects excessive declared body length", async () => {
    await expectError(
      await post(makeApp(), JSON.stringify(config), {
        ...headers,
        "content-length": String(512 * 1024 + 1),
      }),
      413,
      "HTTP_ERROR",
    );
  });

  it.each([undefined, "1"])(
    "rejects oversized actual body with declared length %s",
    async (length) => {
      const requestHeaders = new Headers(headers);

      if (length !== undefined) {
        requestHeaders.set("content-length", length);
      }

      await expectError(
        await post(
          makeApp(),
          JSON.stringify({
            ...config,
            title: "a".repeat(512 * 1024 + 1),
          }),
          requestHeaders,
        ),
        413,
        "HTTP_ERROR",
      );
    },
  );

  it.each([
    { header: "host", value: "example.com" },
    { header: "host", value: null },
    { header: "origin", value: "https://example.com" },
    { header: "X-PaperForge-Intent", value: null },
    { header: "X-PaperForge-Intent", value: "ingestion" },
  ])("rejects invalid protection header $header ($value)", async ({ header, value }) => {
    const requestHeaders = new Headers(headers);
    const get = vi.fn(local.repositories.sources.get);

    if (value === null) {
      requestHeaders.delete(header);
    } else {
      requestHeaders.set(header, value);
    }

    await expectError(
      await post(makeApp({ sources: { get } }), JSON.stringify(config), requestHeaders),
      403,
      "HTTP_ERROR",
    );

    expect(get).not.toHaveBeenCalled();
  });

  it("rejects browser requests missing Origin", async () => {
    const requestHeaders = new Headers(headers);

    requestHeaders.delete("origin");
    requestHeaders.set("sec-fetch-site", "same-origin");

    await expectError(
      await post(makeApp(), JSON.stringify(config), requestHeaders),
      403,
      "HTTP_ERROR",
    );
  });

  it("accepts the Vite development host and rejects it in production", async () => {
    const viteHeaders = {
      ...headers,
      host: "127.0.0.1:5173",
      origin: "http://127.0.0.1:5173",
    };

    const response = await post(makeApp({}, "development"), JSON.stringify(config), viteHeaders);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    QuizAssessmentSchema.parse(await response.json());

    await expectError(
      await post(makeApp({}, "production"), JSON.stringify(config), viteHeaders),
      403,
      "HTTP_ERROR",
    );
  });

  it("rejects pre-cancelled requests before accessing sources", async () => {
    const get = vi.fn(local.repositories.sources.get);

    await expectError(
      await post(
        makeApp({ sources: { get } }),
        JSON.stringify(config),
        headers,
        AbortSignal.abort(),
      ),
      408,
      "HTTP_ERROR",
    );

    expect(get).not.toHaveBeenCalled();
  });

  it("propagates cancellation during source resolution", async () => {
    const controller = new AbortController();

    const app = makeApp({
      sources: {
        get(id) {
          const saved = local.repositories.sources.get(id);

          controller.abort();

          return saved;
        },
      },
    });

    await expectError(
      await post(app, JSON.stringify(config), headers, controller.signal),
      408,
      "HTTP_ERROR",
    );
  });

  it("bounds concurrent requests and releases their slots after the deadline", async () => {
    const draft = await createQuizDraftGenerator({
      sources: local.repositories.sources,
      assessments: { create: () => {} },
    })(config);

    vi.useFakeTimers();

    let entered = 0;
    let allEntered!: () => void;

    const ready = new Promise<void>((resolve) => {
      allEntered = resolve;
    });

    const generateQuiz = vi.fn<QuizGenerationService["generateQuiz"]>(async (_input, options) => {
      entered += 1;

      if (entered > 4) {
        return draft;
      }

      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => {
            reject(new ServiceError("CANCELLED", "Synthetic cancellation."));
          },
          { once: true },
        );

        if (entered === 4) {
          allEntered();
        }
      });
    });

    const app = makeApp({ adapter: { generateQuiz } });

    const pending = Array.from({ length: 4 }, () => post(app));

    await ready;

    await expectError(await post(app), 409, "HTTP_ERROR");

    await vi.advanceTimersByTimeAsync(30_000);

    for (const response of await Promise.all(pending)) {
      await expectError(response, 408, "HTTP_ERROR");
    }

    expect((await post(app)).status).toBe(200);
  });

  it.each(["INVALID_OUTPUT", "INTERNAL_ERROR", "UNKNOWN_FUTURE_CODE"] as const)(
    "sanitizes adapter error %s",
    async (code) => {
      vi.spyOn(console, "error").mockImplementation(() => {});

      const generateQuiz = vi
        .fn<QuizGenerationService["generateQuiz"]>()
        .mockRejectedValue(new ServiceError(code as ServiceErrorCode, "PRIVATE_ADAPTER_DETAILS"));

      const error = await expectError(
        await post(makeApp({ adapter: { generateQuiz } })),
        500,
        "INTERNAL_ERROR",
      );

      expect(error.message).toBe(
        code === "INVALID_OUTPUT"
          ? "The AI returned an invalid quiz. Generate the quiz again."
          : "Quiz generation failed.",
      );
    },
  );

  it("sanitizes unexpected adapter exceptions", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const generateQuiz = vi
      .fn<QuizGenerationService["generateQuiz"]>()
      .mockRejectedValue(new Error("PRIVATE_EXCEPTION"));

    const error = await expectError(
      await post(makeApp({ adapter: { generateQuiz } })),
      500,
      "INTERNAL_ERROR",
    );

    expect(error.message).toBe("Quiz generation failed.");
  });

  it("sanitizes repository failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const app = makeApp({
      sources: {
        get() {
          throw new Error("PRIVATE_DATABASE_PATH");
        },
      },
    });

    const error = await expectError(await post(app), 500, "INTERNAL_ERROR");

    expect(error.message).toBe("Quiz generation failed.");
  });

  it("sanitizes assessment persistence failures without returning an unsaved draft", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const app = makeApp({
      assessments: {
        create() {
          throw new Error("PRIVATE_SQLITE_WRITE_ERROR");
        },
      },
    });

    const error = await expectError(await post(app), 500, "INTERNAL_ERROR");

    expect(error.message).toBe("The generated quiz could not be saved.");
    expect(local.repositories.assessments.list()).toEqual([]);
  });
});

describe("POST /api/v1/quizzes/generate with the offline AI adapter", () => {
  const secondReference = {
    documentId: notes.id,
    segmentId: notes.segments[1]!.id,
  };

  const aiConfig = QuizGenerationConfigSchema.parse({
    ...config,
    sourceReferences: [reference, secondReference],
    targetDifficulty: "medium",
  });

  // Explicit test-only prompt budgets, independent of future live provider settings.
  const limits = { maxQuestions: 64, maxPromptBytes: 64 * 1024 };

  let fetcher: typeof globalThis.fetch;

  beforeEach(() => {
    fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Unexpected network request.");
    });
  });

  afterEach(() => {
    expect(fetcher).not.toHaveBeenCalled();
  });

  function providerResponse(): QuizAiProviderResponse {
    return {
      questions: [
        {
          slot: "q1",
          kind: "mcq",
          prompt: "Which structure removes the latest inserted item first?",
          options: ["Queue", "Stack"],
          correctOptionIndex: 1,
          explanation: "A stack follows Last-In, First-Out order.",
          citations: ["e1"],
        },
        {
          slot: "q2",
          kind: "trueFalse",
          prompt: "A queue removes the latest inserted item first.",
          correctAnswer: false,
          explanation: "A queue follows First-In, First-Out order.",
          citations: ["e1"],
        },
        {
          slot: "q3",
          kind: "trueFalse",
          prompt: "In-order traversal outputs binary search tree keys in ascending order.",
          correctAnswer: true,
          explanation: "The instructional passage describes ascending sorted output.",
          citations: ["e2"],
        },
        {
          slot: "q4",
          kind: "fillInBlank",
          blankSentence: { before: "A queue follows ", after: " order." },
          acceptedAnswers: ["FIFO", "First-In, First-Out"],
          explanation: "The earliest inserted item is removed first.",
          citations: ["e1"],
        },
        {
          slot: "q5",
          kind: "shortAnswer",
          prompt: "Which traversal outputs binary search tree keys in sorted order?",
          answer: { mode: "exact", acceptedAnswers: ["In-order traversal"] },
          explanation: "In-order traversal outputs keys in ascending order.",
          citations: ["e2"],
        },
        {
          slot: "q6",
          kind: "shortAnswer",
          prompt: "Compare stack removal order with in-order tree traversal.",
          answer: {
            mode: "modelAnswer",
            modelAnswer:
              "A stack removes the latest inserted item first. In-order traversal outputs keys in ascending order.",
            guidance: "Credit accurate descriptions of both ordering rules.",
          },
          explanation: "The two passages describe different ordering rules.",
          citations: ["e1", "e2"],
        },
      ],
    };
  }

  function changedQuestion(index: number, changes: Record<string, unknown>) {
    return {
      questions: providerResponse().questions.map((question, position) =>
        position === index ? { ...question, ...changes } : question,
      ),
    };
  }

  function makeAiApp(provider: QuizAiProvider) {
    return makeApp({ adapter: createQuizAiGeneration({ provider, limits }) });
  }

  it("returns and durably persists a canonical quiz through the real prompt and response pipeline", async () => {
    // Attach a synthetic original to the existing persisted source.
    asTestOwner(local, () =>
      local.persistSourceImport(notes, Buffer.from("Synthetic original file bytes."), () => {}),
    );
    const originalFileKey = asTestOwner(local, () =>
      local.repositories.sources.get(notes.id),
    )?.originalFileKey;

    if (!originalFileKey) {
      throw new Error("Expected retained synthetic source storage.");
    }

    const provider = vi
      .fn<QuizAiProvider>()
      .mockResolvedValue(
        JSON.stringify({ questions: [...providerResponse().questions].reverse() }),
      );
    const create = vi.spyOn(local.repositories.assessments, "create");
    const save = vi.spyOn(local.repositories.assessments, "save");

    const response = await post(makeAiApp(provider), JSON.stringify(aiConfig));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const rawQuiz: unknown = await response.json();
    const quiz = QuizAssessmentSchema.parse(rawQuiz);

    expect(quiz).toEqual(rawQuiz);
    expect(checkQuizGenerationConformity(quiz, aiConfig).conforms).toBe(true);
    expect(quiz.title).toBe(aiConfig.title);

    expect(quiz.questions.map(({ kind }) => kind)).toEqual([
      "mcq",
      "trueFalse",
      "trueFalse",
      "fillInBlank",
      "shortAnswer",
      "shortAnswer",
    ]);
    expect(quiz.questions.map(({ cognitiveLevel }) => cognitiveLevel)).toEqual([
      "remember",
      "understand",
      "remember",
      "understand",
      "remember",
      "understand",
    ]);

    for (const question of quiz.questions) {
      expect(question.marksHundredths).toBe(200);
      expect(question.difficulty).toBe("medium");
    }

    const mcq = quiz.questions[0];
    if (mcq?.kind !== "mcq") throw new Error("Expected MCQ.");

    expect(mcq.options[1]?.content).toEqual({
      blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Stack" }] }],
    });
    expect(mcq.correctOptionId).toBe(mcq.options[1]!.id);

    expect(quiz.questions[1]).toMatchObject({ kind: "trueFalse", correctAnswer: false });
    expect(quiz.questions[2]).toMatchObject({ kind: "trueFalse", correctAnswer: true });
    expect(quiz.questions[3]).toMatchObject({
      kind: "fillInBlank",
      acceptedAnswers: ["FIFO", "First-In, First-Out"],
    });
    expect(quiz.questions[4]).toMatchObject({
      kind: "shortAnswer",
      answer: { mode: "exact", acceptedAnswers: ["In-order traversal"] },
    });
    expect(quiz.questions[5]).toMatchObject({
      kind: "shortAnswer",
      answer: { mode: "modelAnswer" },
    });

    expect(quiz.sourceReferences).toEqual([reference, secondReference]);
    expect(quiz.questions.map(({ sourceReferences }) => sourceReferences)).toEqual([
      [reference],
      [reference],
      [secondReference],
      [reference],
      [secondReference],
      [reference, secondReference],
    ]);

    expect(provider).toHaveBeenCalledTimes(1);
    const [prompt, options] = provider.mock.calls[0]!;
    const expectedPrompt = buildQuizAiPrompt(
      {
        config: aiConfig,
        instructionalSources: resolveInstructionalContext(
          aiConfig.sourceReferences,
          local.repositories.sources,
        ),
      },
      limits,
    ).providerPrompt;

    expect(prompt).toStrictEqual(expectedPrompt);
    expect(Object.keys(prompt).sort()).toEqual(["contents", "systemInstruction"]);
    expect(options?.signal).toBeInstanceOf(AbortSignal);

    expect(JSON.parse(prompt.contents)).toMatchObject({
      instructionalEvidence: [
        { id: "e1", text: notes.segments[0]!.text },
        { id: "e2", text: notes.segments[1]!.text },
      ],
    });

    const material = `${prompt.systemInstruction}\n${prompt.contents}`;
    for (const privateValue of [
      notes.id,
      reference.segmentId,
      secondReference.segmentId,
      notes.fileName,
      originalFileKey,
      root,
      aiConfig.title,
      "Synthetic original file bytes.",
    ]) {
      expect(material).not.toContain(privateValue);
      expect(material).not.toContain(JSON.stringify(privateValue).slice(1, -1));
    }

    for (const privateField of [
      "config",
      "slots",
      "evidence",
      "sourceReferences",
      "originalFileKey",
    ]) {
      expect(material).not.toContain(JSON.stringify(privateField));
    }

    expect(create).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    expect(asTestOwner(local, () => local.repositories.assessments.get(quiz.id))).toStrictEqual(
      quiz,
    );
  });

  it.each([
    { name: "malformed JSON", output: `{PRIVATE_${notes.id}` },
    { name: "unknown evidence alias", output: changedQuestion(0, { citations: ["e99"] }) },
    { name: "repeated evidence alias", output: changedQuestion(0, { citations: ["e1", "e1"] }) },
    { name: "missing question slot", output: { questions: providerResponse().questions.slice(1) } },
    { name: "duplicate question slot", output: changedQuestion(2, { slot: "q2" }) },
  ])("returns a sanitized error after one repair attempt for $name", async ({ output }) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const provider = vi.fn<QuizAiProvider>().mockResolvedValue(output);

    const error = await expectError(
      await post(makeAiApp(provider), JSON.stringify(aiConfig)),
      500,
      "INTERNAL_ERROR",
    );

    expect(error.message).toBe("The AI returned an invalid quiz. Generate the quiz again.");
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "provider unavailable",
      failure: new ServiceError("PROVIDER_UNAVAILABLE", `PRIVATE_${notes.id}`),
      status: 503,
      code: "HTTP_ERROR",
      message: "Quiz generation is temporarily unavailable.",
    },
    {
      name: "unexpected provider exception",
      failure: new Error(`PRIVATE_${reference.segmentId}`),
      status: 500,
      code: "INTERNAL_ERROR",
      message: "Quiz generation failed.",
    },
  ] as const)(
    "sanitizes $name without retry or fallback",
    async ({ failure, status, code, message }) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const provider = vi.fn<QuizAiProvider>().mockRejectedValue(failure);

      const error = await expectError(
        await post(makeAiApp(provider), JSON.stringify(aiConfig)),
        status,
        code,
      );

      expect(error.message).toBe(message);
      expect(provider).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { documentId: randomUUID() },
    { documentId: notes.id, segmentId: randomUUID() },
    { documentId: fixtures.sources.unusableScan.id },
  ])("rejects unavailable evidence before dispatch", async (invalidReference) => {
    const provider = vi.fn<QuizAiProvider>();

    const error = await expectError(
      await post(
        makeAiApp(provider),
        JSON.stringify({ ...aiConfig, sourceReferences: [invalidReference] }),
      ),
      422,
      "HTTP_ERROR",
    );

    expect(error.message).toBe(
      invalidReference.documentId === fixtures.sources.unusableScan.id
        ? "Choose a different part of " +
            fixtures.sources.unusableScan.fileName +
            " or upload a clearer copy."
        : "Choose a readable source or upload a clearer copy.",
    );
    expect(provider).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "wrong local intent",
      body: JSON.stringify(aiConfig),
      requestHeaders: { ...headers, "X-PaperForge-Intent": "ingestion" },
      status: 403,
      code: "HTTP_ERROR",
    },
    {
      name: "malformed request JSON",
      body: "{invalid",
      requestHeaders: headers,
      status: 400,
      code: "INVALID_JSON",
    },
    {
      name: "invalid quiz configuration",
      body: JSON.stringify({ ...aiConfig, title: "" }),
      requestHeaders: headers,
      status: 400,
      code: "VALIDATION_ERROR",
    },
  ] as const)(
    "rejects $name before reading sources or dispatching",
    async ({ body, requestHeaders, status, code }) => {
      const get = vi.spyOn(local.repositories.sources, "get");
      const provider = vi.fn<QuizAiProvider>();

      await expectError(await post(makeAiApp(provider), body, requestHeaders), status, code);

      expect(get).not.toHaveBeenCalled();
      expect(provider).not.toHaveBeenCalled();
    },
  );

  it("cancels generation and rejects a successful provider response returned after abort", async () => {
    const controller = new AbortController();
    const provider = vi.fn<QuizAiProvider>().mockImplementation(async () => {
      controller.abort();
      return providerResponse();
    });

    const error = await expectError(
      await post(makeAiApp(provider), JSON.stringify(aiConfig), headers, controller.signal),
      408,
      "HTTP_ERROR",
    );

    expect(error.message).toBe("Quiz generation was cancelled or exceeded its time limit.");
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("preserves deterministic production-mode generation without adapter injection", async () => {
    const provider = vi.fn<QuizAiProvider>().mockResolvedValue(providerResponse());
    const aiApp = makeAiApp(provider);

    const injectedResponse = await post(aiApp, JSON.stringify(aiConfig));
    expect(injectedResponse.status).toBe(200);
    expect(QuizAssessmentSchema.parse(await injectedResponse.json()).title).toBe(aiConfig.title);

    const defaultResponse = await post(makeApp({}, "production"), JSON.stringify(aiConfig));
    expect(defaultResponse.status).toBe(200);
    expect(defaultResponse.headers.get("cache-control")).toBe("no-store");

    const quiz = QuizAssessmentSchema.parse(await defaultResponse.json());
    expect(quiz.title).toBe(`[Deterministic mock] ${aiConfig.title}`);
    expect(checkQuizGenerationConformity(quiz, aiConfig).conforms).toBe(true);
    expect(provider).toHaveBeenCalledTimes(1);
  });
});
