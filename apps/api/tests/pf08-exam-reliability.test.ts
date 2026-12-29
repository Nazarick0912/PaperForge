import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  EXAM_GENERATION_INTENT_VALUE,
  GenerateExamAssessmentResponseSchema,
  calculateExamAssessmentMarks,
  checkExamBlueprintConformity,
  type ExamBlueprint,
} from "@paperforge/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAiRuntime } from "../src/ai-runtime.js";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { planCompatibleExamBatches } from "../src/services/ai/compatible-exam-batches.js";
import { allocateBatchSourceTargets } from "../src/services/ai/passage-packing.js";
import { createOpenAiCompatibleClient } from "../src/services/ai/openai-compatible-client.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { testAuth } from "./helpers/auth.js";

const HOST = "127.0.0.1:3000";
const ORIGIN = "http://" + HOST;
const MODEL_ID = "synthetic-exam-model";
const API_KEY = "pf08-secret-key-never-log";

interface CapturedCall {
  readonly url: string;
  readonly stream: boolean;
  readonly response_format?: { readonly type: string };
  readonly messages: readonly { readonly role: string; readonly content: string }[];
}

let server: Server;
let baseUrl = "";
let calls: CapturedCall[] = [];
let respond: (res: ServerResponse, call: CapturedCall) => void = (res) => {
  res.writeHead(500).end("unconfigured");
};

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        stream: boolean;
        response_format?: { type: string };
        messages: { role: string; content: string }[];
      };
      const call: CapturedCall = {
        url: req.url ?? "",
        stream: parsed.stream,
        ...(parsed.response_format ? { response_format: parsed.response_format } : {}),
        messages: parsed.messages,
      };
      calls.push(call);
      respond(res, call);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  calls = [];
  vi.restoreAllMocks();
});

function sendJsonAnswer(res: ServerResponse, content: string) {
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }));
}

function sendSseAnswer(res: ServerResponse, content: string) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const midpoint = Math.max(1, Math.floor(content.length / 2));
  const parts = [content.slice(0, midpoint), content.slice(midpoint)];
  for (const part of parts) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
  }
  res.write(
    `data: ${JSON.stringify({
      choices: [{ delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 },
    })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

function makeFullLength24LeafBlueprint(title = "PF-08 Full-Length 100-Mark Exam"): ExamBlueprint {
  // Exact Railway reproduction topology: 4 compulsory main questions, 24 assessable leaves, 100 marks.
  // Each main question has 6 parts summing to 25 marks (4 + 4 + 4 + 4 + 4 + 5 = 25 marks).
  const partMarks = [400, 400, 400, 400, 400, 500];
  return {
    id: randomUUID(),
    title,
    structuralSourceReferences: [],
    sections: [
      {
        id: randomUUID(),
        title: "Section A — Compulsory Questions",
        answeringPolicy: { mode: "all" },
        items: Array.from({ length: 4 }, () => ({
          id: randomUUID(),
          kind: "group" as const,
          children: partMarks.map((marksHundredths) => ({
            id: randomUUID(),
            kind: "question" as const,
            marksHundredths,
          })),
        })),
      },
    ],
  };
}

function makeSmallBlueprint(): ExamBlueprint {
  return {
    id: randomUUID(),
    title: "PF-08 Small Synthetic Exam",
    structuralSourceReferences: [],
    sections: [
      {
        id: randomUUID(),
        title: "Section A",
        answeringPolicy: { mode: "all" },
        items: [
          { id: randomUUID(), kind: "question", marksHundredths: 500 },
          {
            id: randomUUID(),
            kind: "group",
            children: [
              { id: randomUUID(), kind: "question", marksHundredths: 500 },
              { id: randomUUID(), kind: "question", marksHundredths: 500 },
            ],
          },
        ],
      },
    ],
  };
}

function collectBatchSlots(payload: {
  blueprint: { sections: { items: unknown[] }[] };
}): { slot: string; marksHundredths: number }[] {
  const visit = (node: {
    kind: string;
    slot?: string;
    marksHundredths?: number;
    children?: unknown[];
  }): { slot: string; marksHundredths: number }[] =>
    node.kind === "question"
      ? [{ slot: node.slot!, marksHundredths: node.marksHundredths! }]
      : (node.children ?? []).flatMap((child) =>
          visit(
            child as {
              kind: string;
              slot?: string;
              marksHundredths?: number;
              children?: unknown[];
            },
          ),
        );
  return payload.blueprint.sections.flatMap((section) =>
    section.items.flatMap((item) =>
      visit(
        item as {
          kind: string;
          slot?: string;
          marksHundredths?: number;
          children?: unknown[];
        },
      ),
    ),
  );
}

function setupApp(extraEnv: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "pf08-exam-"));
  const local = openLocalPersistence(root);
  const env = parseEnv({
    NODE_ENV: "test",
    AI_PROVIDER: "openai-compatible",
    AI_MODEL: MODEL_ID,
    AI_BASE_URL: baseUrl,
    AI_API_KEY: API_KEY,
    ...extraEnv,
  });
  const runtime = createAiRuntime(env, local);
  const app = createApp(env, {
    auth: testAuth(local.repositories),
    ...runtime,
    assessments: {
      repository: local.repositories.assessments,
      privateDir: root,
      pdf: async () => Buffer.from("%PDF-synthetic"),
    },
  });
  const auth = testAuth(local.repositories);
  return {
    app,
    local,
    asOwner: auth.asOwner,
    send(body: unknown, signal?: AbortSignal) {
      return app.request("/api/v1/exams/generate", {
        method: "POST",
        headers: {
          host: HOST,
          origin: ORIGIN,
          "content-type": "application/json",
          "X-PaperForge-Intent": EXAM_GENERATION_INTENT_VALUE,
        },
        body: JSON.stringify(body),
        signal,
      });
    },
    async [Symbol.asyncDispose]() {
      await runtime.jobs.shutdown();
      local.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("PF-08.1 — Live examination generation reliability", () => {
  it("plans hierarchy-aligned batches: 1 batch for small exams, 4 batches for 4x6 (24-leaf / 100-mark) exam, and chunks oversized single groups cleanly", () => {
    const small = planCompatibleExamBatches(makeSmallBlueprint());
    expect(small.batches).toHaveLength(1);
    expect(small.totalLeaves).toBe(3);
    expect(small.totalMarksHundredths).toBe(1500);

    const full = planCompatibleExamBatches(makeFullLength24LeafBlueprint());
    expect(full.totalLeaves).toBe(24);
    expect(full.totalMarksHundredths).toBe(10000);
    expect(full.batches).toHaveLength(4);
    expect(full.batches.map((b) => [b.leafCount, b.marksHundredths])).toEqual([
      [6, 2500],
      [6, 2500],
      [6, 2500],
      [6, 2500],
    ]);

    // Single oversized group with 12 parts should split cleanly into 2 continuation sub-batches
    const oversizedGroupId = randomUUID();
    const oversized = planCompatibleExamBatches({
      id: randomUUID(),
      title: "Oversized single group",
      structuralSourceReferences: [],
      sections: [
        {
          id: randomUUID(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: oversizedGroupId,
              kind: "group",
              children: Array.from({ length: 12 }, () => ({
                id: randomUUID(),
                kind: "question" as const,
                marksHundredths: 200,
              })),
            },
          ],
        },
      ],
    });
    expect(oversized.batches).toHaveLength(2);
    expect(oversized.batches[0]!.leafCount).toBe(8);
    expect(oversized.batches[0]!.startedSplitGroupIds).toContain(oversizedGroupId);
    expect(oversized.batches[1]!.leafCount).toBe(4);
    expect(oversized.batches[1]!.continuedGroupId).toBe(oversizedGroupId);

    // Target allocation across 2 sources and 4 batches sums back to exact paper targets
    const allocated = allocateBatchSourceTargets(
      [
        { source: 1, questions: 12 },
        { source: 2, questions: 12 },
      ],
      [6, 6, 6, 6],
    );
    expect(allocated.map((batch) => batch.reduce((s, e) => s + e.questions, 0))).toEqual([
      6, 6, 6, 6,
    ]);
    expect(allocated.flat().reduce((sum, e) => (e.source === 1 ? sum + e.questions : sum), 0)).toBe(
      12,
    );
    expect(allocated.flat().reduce((sum, e) => (e.source === 2 ? sum + e.questions : sum), 0)).toBe(
      12,
    );
  });

  it("generates a full-length 4-question, 24-leaf, 100-mark exam via SSE-streamed hierarchy batches with source coverage, diversity context, atomic persistence and requestId deduplication", async () => {
    await using harness = setupApp();
    const src1 = createServiceFixtures().sources.instructional;
    const src2 = createServiceFixtures().sources.instructional;
    src2.id = randomUUID();
    src2.fileName = "Graphs-and-Trees.pdf";
    src2.segments = src2.segments.map((segment, index) => ({
      ...segment,
      id: randomUUID(),
      text: `${segment.text}\nBalanced trees topic ${index + 1}: AVL rotations maintain logarithmic height for insert and search operations.`,
    }));
    const pastPaper = createServiceFixtures().sources.instructional;
    pastPaper.id = randomUUID();
    pastPaper.fileName = "Past-Paper-2025.pdf";
    pastPaper.segments = pastPaper.segments.map((segment) => ({ ...segment, id: randomUUID() }));

    const blueprint: ExamBlueprint = {
      ...makeFullLength24LeafBlueprint(),
      structuralSourceReferences: [{ documentId: pastPaper.id }],
    };

    harness.asOwner(() => {
      harness.local.repositories.sources.save(src1);
      harness.local.repositories.sources.save(src2);
      harness.local.repositories.sources.save(pastPaper);
      const draftId = randomUUID();
      const candidate = {
        id: draftId,
        title: blueprint.title,
        structuralSourceReferences: blueprint.structuralSourceReferences,
        sections: blueprint.sections,
        extractionIssues: [],
      };
      harness.local.repositories.examBlueprintLifecycle.createDraft({
        id: draftId,
        sourceDocumentId: pastPaper.id,
        extractionMode: "offline",
        originalCandidate: candidate,
        workingDraft: {
          id: draftId,
          title: blueprint.title,
          structuralSourceReferences: blueprint.structuralSourceReferences,
          sections: blueprint.sections.map((section) => ({
            id: section.id,
            title: section.title,
            instructions: "",
            policyMode: "all" as const,
            rawRequiredCount: "",
            items: section.items.map((item) =>
              item.kind === "question"
                ? {
                    id: item.id,
                    kind: "question" as const,
                    rawMarks: String(item.marksHundredths / 100),
                    guidance: "",
                  }
                : {
                    id: item.id,
                    kind: "group" as const,
                    guidance: "",
                    children: item.children.map((child) =>
                      child.kind === "question"
                        ? {
                            id: child.id,
                            kind: "question" as const,
                            rawMarks: String(child.marksHundredths / 100),
                            guidance: "",
                          }
                        : {
                            id: child.id,
                            kind: "group" as const,
                            guidance: "",
                            children: child.children.map((leaf) => ({
                              id: leaf.id,
                              kind: "question" as const,
                              rawMarks: String(leaf.marksHundredths / 100),
                              guidance: "",
                            })),
                          },
                    ),
                  },
            ),
          })),
        },
        reviewDecisions: [],
        nowIso: "2026-06-01T00:00:00.000Z",
      });
      harness.local.repositories.examBlueprintLifecycle.confirmDraftAtomically({
        draftId,
        expectedRevision: 1,
        buildConfirmation: () => ({
          blueprint,
          reviewDecisionsSnapshot: [],
          confirmedAt: "2026-06-01T00:01:00.000Z",
        }),
      });
    });

    const instructionalReferences = [
      { documentId: src1.id, segmentId: src1.segments[0]!.id },
      { documentId: src2.id, segmentId: src2.segments[0]!.id },
    ];

    respond = (res, call) => {
      expect(call.stream).toBe(true);
      const body = JSON.parse(call.messages[1]!.content) as {
        batch: { index: number; total: number };
        blueprint: { sections: { items: unknown[] }[] };
        priorQuestions?: { slot: string; topic: string; citations: string[] }[];
        instructionalEvidence: { id: string; source: number }[];
      };
      expect(body.batch.total).toBe(4);
      if (body.batch.index > 1) {
        expect(body.priorQuestions?.length).toBe((body.batch.index - 1) * 6);
      } else {
        expect(body.priorQuestions).toBeUndefined();
      }
      const slots = collectBatchSlots(body);
      expect(slots).toHaveLength(6);
      const source1Alias = body.instructionalEvidence.find((e) => e.source === 1)!.id;
      const source2Alias = body.instructionalEvidence.find((e) => e.source === 2)!.id;
      sendSseAnswer(
        res,
        JSON.stringify({
          leaves: slots.map(({ slot, marksHundredths }, idx) => ({
            slot,
            question: `Batch ${body.batch.index} distinct question ${slot} on concept ${idx + 1}.`,
            modelAnswer: `Complete worked answer for ${slot}.`,
            markingGuidance: `Award marks for accurate reasoning on ${slot}.`,
            criteria: [
              { description: "Core principle", marksHundredths: marksHundredths - 100 },
              { description: "Applied justification", marksHundredths: 100 },
            ],
            citations: [idx % 2 === 0 ? source1Alias : source2Alias],
          })),
        }),
      );
    };

    const requestId = randomUUID();
    const response = await harness.send({
      requestId,
      blueprintId: blueprint.id,
      instructionalReferences,
    });
    const rawBody = await response.json();
    expect(response.status, JSON.stringify(rawBody)).toBe(201);
    expect(calls).toHaveLength(4);

    const parsed = GenerateExamAssessmentResponseSchema.parse(rawBody);
    expect(parsed.deduplicated).toBe(false);
    expect(checkExamBlueprintConformity(parsed.assessment, blueprint).conforms).toBe(true);
    expect(calculateExamAssessmentMarks(parsed.assessment)).toMatchObject({
      offeredMarksHundredths: 10000,
      requiredMarksHundredths: 10000,
    });
    expect(parsed.summary.leafCount).toBe(24);
    expect(parsed.assessment.sections[0]!.items).toHaveLength(4);
    // Both instructional sources are grounded in the generated paper
    const citedDocs = new Set(parsed.assessment.sourceReferences.map((r) => r.documentId));
    expect(citedDocs).toEqual(new Set([src1.id, src2.id]));

    // Replaying the exact same requestId returns the persisted exam without calling the provider again
    const replay = await harness.send({
      requestId,
      blueprintId: blueprint.id,
      instructionalReferences,
    });
    expect(replay.status).toBe(200);
    const replayed = GenerateExamAssessmentResponseSchema.parse(await replay.json());
    expect(replayed.deduplicated).toBe(true);
    expect(replayed.assessment.id).toBe(parsed.assessment.id);
    expect(calls).toHaveLength(4);
  });

  it("repairs only the failing batch when one leaf in batch 3 has invalid criteria marks", async () => {
    await using harness = setupApp();
    const src = createServiceFixtures().sources.instructional;
    harness.asOwner(() => harness.local.repositories.sources.save(src));
    const instructionalReferences = [{ documentId: src.id, segmentId: src.segments[0]!.id }];
    const plan = makeFullLength24LeafBlueprint();

    let failedBatch3Once = false;
    respond = (res, call) => {
      const body = JSON.parse(call.messages[1]!.content) as {
        batch: { index: number; total: number };
        blueprint: { sections: { items: unknown[] }[] };
      };
      const slots = collectBatchSlots(body);
      const breakMarks = body.batch.index === 3 && !failedBatch3Once;
      if (breakMarks) failedBatch3Once = true;
      sendJsonAnswer(
        res,
        JSON.stringify({
          leaves: slots.map(({ slot, marksHundredths }, idx) => ({
            slot,
            question: `Question for ${slot}.`,
            modelAnswer: `Model answer for ${slot}.`,
            markingGuidance: "Award marks for clarity.",
            criteria: [
              {
                description: "Point",
                marksHundredths: breakMarks && idx === 0 ? marksHundredths - 50 : marksHundredths,
              },
            ],
            citations: ["e1"],
          })),
        }),
      );
    };

    const response = await harness.send({
      requestId: randomUUID(),
      instructionalReferences,
      plan,
    });
    expect(response.status).toBe(201);
    // 4 batches + 1 batch-local repair = 5 provider calls (never 8!)
    expect(calls).toHaveLength(5);
    expect(calls[3]!.messages[0]!.content).toMatch(/q13.*350.*400/u);
    const parsed = GenerateExamAssessmentResponseSchema.parse(await response.json());
    expect(parsed.summary.leafCount).toBe(24);
    expect(calculateExamAssessmentMarks(parsed.assessment)).toMatchObject({
      offeredMarksHundredths: 10000,
      requiredMarksHundredths: 10000,
    });
  });

  it("keeps small synthetic exams on a single provider call", async () => {
    await using harness = setupApp();
    const src = createServiceFixtures().sources.instructional;
    harness.asOwner(() => harness.local.repositories.sources.save(src));
    const instructionalReferences = [{ documentId: src.id, segmentId: src.segments[0]!.id }];
    const plan = makeSmallBlueprint();

    respond = (res, call) => {
      const body = JSON.parse(call.messages[1]!.content) as {
        batch?: unknown;
        blueprint: { sections: { items: unknown[] }[] };
      };
      expect(body.batch).toBeUndefined();
      const slots = collectBatchSlots(body);
      sendSseAnswer(
        res,
        JSON.stringify({
          leaves: slots.map(({ slot }) => ({
            slot,
            question: `Small exam question ${slot}.`,
            modelAnswer: `Answer for ${slot}.`,
            markingGuidance: "Check key points.",
            criteria: [],
            citations: ["e1"],
          })),
        }),
      );
    };

    const response = await harness.send({
      requestId: randomUUID(),
      instructionalReferences,
      plan,
    });
    expect(response.status).toBe(201);
    expect(calls).toHaveLength(1);
    const parsed = GenerateExamAssessmentResponseSchema.parse(await response.json());
    expect(parsed.summary.leafCount).toBe(3);
    expect(calculateExamAssessmentMarks(parsed.assessment)).toMatchObject({
      offeredMarksHundredths: 1500,
      requiredMarksHundredths: 1500,
    });
  });

  it("classifies Cloudflare HTTP 524, 504, 408 as timeouts, 503 as unavailable, and 413/context_length_exceeded as request-too-large without persisting partial exams or leaking secrets", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const model = createOpenAiCompatibleClient({
      baseUrl,
      modelId: MODEL_ID,
      apiKey: API_KEY,
      timeoutMs: 5_000,
    });
    const baseReq = {
      schemaName: "exam",
      systemInstruction: "Return JSON.",
      userText: "PRIVATE-PROMPT-SENTINEL",
      jsonSchema: { type: "object" },
      maxTextBytes: 4096,
    };

    for (const status of [408, 504, 524]) {
      respond = (res) => res.writeHead(status).end("Cloudflare gateway timeout");
      await expect(model.generate(baseReq)).rejects.toMatchObject({
        reason: "timeout",
        httpStatus: status,
        retryable: true,
        message: "The AI server took too long to respond.",
      });
    }

    respond = (res) => res.writeHead(502).end("Bad gateway");
    await expect(model.generate(baseReq)).rejects.toMatchObject({
      reason: "unavailable",
      httpStatus: 502,
      retryable: true,
      message: "The AI server is having problems. Try again later.",
    });

    calls = [];
    respond = (res) =>
      res.writeHead(400, { "content-type": "application/json" }).end(
        JSON.stringify({
          error: {
            code: "context_length_exceeded",
            type: "invalid_request_error",
            message: `Never leak ${API_KEY} or PRIVATE-PROMPT-SENTINEL`,
          },
        }),
      );
    await expect(model.generate(baseReq)).rejects.toMatchObject({
      reason: "request-too-large",
      httpStatus: 400,
      retryable: false,
    });
    // Must stop immediately instead of retrying 3 more response_format variants on context overflow
    expect(calls).toHaveLength(1);

    // Verify sanitized logs contain safe diagnostics and never secrets or prompt text
    const serializedLogs = warn.mock.calls.map(([entry]) => String(entry)).join("\n");
    expect(serializedLogs).toContain('"schema":"exam"');
    expect(serializedLogs).toContain('"providerCode":"context_length_exceeded"');
    expect(serializedLogs).not.toContain(API_KEY);
    expect(serializedLogs).not.toContain("PRIVATE-PROMPT-SENTINEL");

    // Verify atomic persistence: if Batch 3 fails with HTTP 524, zero partial exams are saved
    await using harness = setupApp();
    const src = createServiceFixtures().sources.instructional;
    harness.asOwner(() => harness.local.repositories.sources.save(src));
    const plan = makeFullLength24LeafBlueprint();
    let batchCalls = 0;
    respond = (res, call) => {
      batchCalls += 1;
      if (batchCalls === 3) {
        res.writeHead(524).end("Origin timed out");
        return;
      }
      const body = JSON.parse(call.messages[1]!.content) as {
        blueprint: { sections: { items: unknown[] }[] };
      };
      const slots = collectBatchSlots(body);
      sendJsonAnswer(
        res,
        JSON.stringify({
          leaves: slots.map(({ slot }) => ({
            slot,
            question: `Q ${slot}`,
            modelAnswer: `A ${slot}`,
            markingGuidance: "Guidance",
            criteria: [],
            citations: ["e1"],
          })),
        }),
      );
    };

    const failed = await harness.send({
      requestId: randomUUID(),
      instructionalReferences: [{ documentId: src.id, segmentId: src.segments[0]!.id }],
      plan,
    });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      error: {
        code: "HTTP_ERROR",
        message: "The AI server took too long to respond.",
      },
    });
    expect(harness.asOwner(() => harness.local.repositories.assessments.listExams())).toHaveLength(
      0,
    );
  });

  it("cancels mid-batch without dispatching remaining batches or persisting a partial exam", async () => {
    await using harness = setupApp();
    const src = createServiceFixtures().sources.instructional;
    harness.asOwner(() => harness.local.repositories.sources.save(src));
    const plan = makeFullLength24LeafBlueprint();
    const abort = new AbortController();

    respond = (res, call) => {
      const body = JSON.parse(call.messages[1]!.content) as {
        batch: { index: number };
        blueprint: { sections: { items: unknown[] }[] };
      };
      if (body.batch.index === 2) {
        abort.abort();
      }
      const slots = collectBatchSlots(body);
      sendJsonAnswer(
        res,
        JSON.stringify({
          leaves: slots.map(({ slot }) => ({
            slot,
            question: `Q ${slot}`,
            modelAnswer: `A ${slot}`,
            markingGuidance: "Guidance",
            criteria: [],
            citations: ["e1"],
          })),
        }),
      );
    };

    const response = await harness.send(
      {
        requestId: randomUUID(),
        instructionalReferences: [{ documentId: src.id, segmentId: src.segments[0]!.id }],
        plan,
      },
      abort.signal,
    );
    expect(response.status).toBe(408);
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(harness.asOwner(() => harness.local.repositories.assessments.listExams())).toHaveLength(
      0,
    );
  });
});
