import { afterEach, expect, it, vi } from "vitest";

import { rewriteExamQuestion, rewriteQuizQuestion } from "./rewrites";

const assessmentId = "00000000-0000-4000-8000-000000000001";
const questionId = "2e3d7ec6-d1b0-484d-bceb-50f88cf45a2b";
const content = (text: string) => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
});
const original = {
  id: questionId,
  prompt: content("Explain photosynthesis."),
  sourceReferences: [],
  marksHundredths: 100,
};
const proposedPrompt = content("Explain how plants convert light into chemical energy.");
const examQuestion = {
  ...original,
  kind: "question",
  marking: {
    mode: "descriptive",
    modelAnswer: content("Plants convert light energy into the chemical energy in sugars."),
    guidance: content("Accept an explanation that identifies this energy conversion."),
  },
};
const quizQuestion = {
  ...original,
  prompt: content("Plants use light to produce sugars."),
  kind: "trueFalse",
  correctAnswer: true,
  explanation: content("Photosynthesis converts light energy into chemical energy."),
};
const rewriteMetadata = { questionId, provider: "mock", modelId: "paperforge-mock-rewrite" };
const examResponse = {
  ...rewriteMetadata,
  originalQuestion: examQuestion,
  proposedQuestion: { ...examQuestion, prompt: proposedPrompt },
};
const quizResponse = {
  ...rewriteMetadata,
  originalQuestion: quizQuestion,
  proposedQuestion: {
    ...quizQuestion,
    prompt: content("Light provides energy for photosynthesis."),
  },
};
const instruction = "Make the wording clearer.";
const selectedSourceIds = ["00000000-0000-4000-8000-000000000002"];

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    path: `/api/v1/exams/assessments/${assessmentId}/questions/${questionId}/rewrite`,
    endpoint: rewriteExamQuestion,
    response: examResponse,
    body: { instruction, selectedSourceIds },
    intent: "exam-generation",
  },
  {
    path: `/api/v1/quizzes/assessments/${assessmentId}/questions/${questionId}/rewrite`,
    endpoint: rewriteQuizQuestion,
    response: quizResponse,
    body: { instruction },
    intent: "quiz-generation",
  },
])("posts to $path and validates both questions", async (entry) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(entry.response));
  vi.stubGlobal("fetch", fetcher);

  await expect(entry.endpoint(assessmentId, questionId, entry.body)).resolves.toStrictEqual(
    entry.response,
  );
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    entry.path,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(entry.body),
      credentials: "same-origin",
      redirect: "error",
    }),
  );
  expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("X-PaperForge-Intent")).toBe(
    entry.intent,
  );
});

it.each([
  { endpoint: rewriteExamQuestion, response: examResponse },
  { endpoint: rewriteQuizQuestion, response: quizResponse },
])("rejects a different question ID from $endpoint.name", async ({ endpoint, response }) => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ...response, questionId: "00000000-0000-4000-8000-000000000003" }),
      ),
  );
  await expect(endpoint(assessmentId, questionId, { instruction })).rejects.toMatchObject({
    kind: "validation",
  });
});

it("rejects a malformed proposed question even when the response ID matches", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        ...quizResponse,
        proposedQuestion: { ...quizQuestion, correctAnswer: "true" },
      }),
    ),
  );
  await expect(
    rewriteQuizQuestion(assessmentId, questionId, { instruction }),
  ).rejects.toMatchObject({
    kind: "validation",
    status: 200,
  });
});
