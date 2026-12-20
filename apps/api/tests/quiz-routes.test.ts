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
import type { QuizRouteDependencies } from "../src/modules/quiz/routes.js";
import {
  MAX_GENERATION_TEXT_LENGTH,
  MAX_GENERATION_TEXT_SEGMENTS,
} from "../src/services/ai/evidence.js";
import type { QuizGenerationService } from "../src/services/ai/index.js";
import { ServiceError, type ServiceErrorCode } from "../src/services/errors.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";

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

  local.repositories.sources.save(notes);
  local.repositories.sources.save(fixtures.sources.unusableScan);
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
      quiz: {
        sources: local.repositories.sources,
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
    const response = await post(createApp(env));

    expect(response.status).toBe(404);
    expect(ApiErrorResponseSchema.parse(await response.json()).error.code).toBe("NOT_FOUND");
  });

  it("generates an unsaved quiz with all question formats alongside Exam routes", async () => {
    const app = createApp(env, {
      quiz: {
        sources: local.repositories.sources,
      },
      exam: {
        sources: local.repositories.sources,
        blueprintLifecycle: local.repositories.examBlueprintLifecycle,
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

    expect(local.repositories.assessments.get(quiz.id)).toBeUndefined();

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

  it.each(["segment count", "text length"])("rejects oversized evidence by %s", async (limit) => {
    const source: SourceDocument = {
      ...notes,
      id: randomUUID(),
      segments:
        limit === "segment count"
          ? Array.from({ length: MAX_GENERATION_TEXT_SEGMENTS + 1 }, () => ({
              id: randomUUID(),
              text: "Synthetic instructional text.",
            }))
          : [
              {
                id: randomUUID(),
                text: "a".repeat(MAX_GENERATION_TEXT_LENGTH + 1),
              },
            ],
    };

    local.repositories.sources.save(source);

    const error = await expectError(
      await post(
        makeApp(),
        JSON.stringify({
          ...config,
          sourceReferences: [{ documentId: source.id }],
        }),
      ),
      422,
      "HTTP_ERROR",
    );

    expect(error.message).toContain("32 segments");
    expect(error.message).toContain("24,000");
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
        "content-length": String(16 * 1024 + 1),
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
            title: "a".repeat(16 * 1024 + 1),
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
    const draft = await createQuizDraftGenerator(local.repositories.sources)(config);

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

      expect(error.message).toBe("Quiz generation failed.");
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
});
