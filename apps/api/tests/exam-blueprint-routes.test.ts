import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ApiErrorResponseSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  ExamBlueprintExtractionResponseSchema,
  SourceDocumentSchema,
  projectSourceSegmentText,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createExamBlueprintExtraction } from "../src/modules/exam/extract-exam-blueprint.js";
import { ServiceError } from "../src/services/errors.js";
import { examples, paper } from "./helpers/exam-structural-sources.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

function setupApp(options?: {
  nodeEnv?: "development" | "test" | "production";
  timeoutMs?: number;
  maxConcurrentExtractions?: number;
  extractBlueprint?: ReturnType<typeof createExamBlueprintExtraction>;
}) {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-exam-routes-"));
  const local = openLocalPersistence(root);
  const env = parseEnv({
    NODE_ENV: options?.nodeEnv ?? "test",
    PAPERFORGE_VISION_MODE: "native-only",
  });
  const app = createApp(env, {
    auth: testAuth(local.repositories),
    exam: {
      sources: local.repositories.sources,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options?.maxConcurrentExtractions !== undefined
        ? { maxConcurrentExtractions: options.maxConcurrentExtractions }
        : {}),
      ...(options?.extractBlueprint !== undefined
        ? { extractBlueprint: options.extractBlueprint }
        : {}),
    },
  });
  const host = `${env.HOST}:${env.PORT}`;
  const validHeaders = {
    host,
    origin: `http://${host}`,
    "content-type": "application/json",
    [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  };
  return {
    root,
    local,
    env,
    app,
    host,
    validHeaders,
    cleanup() {
      local.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function saveWithFreshId(
  local: ReturnType<typeof openLocalPersistence>,
  template: SourceDocument,
): SourceDocument {
  const doc = SourceDocumentSchema.parse({
    ...structuredClone(template),
    id: randomUUID(),
  });
  asTestOwner(local, () => local.repositories.sources.save(doc));
  return doc;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("POST /api/v1/exams/blueprint-candidates/extract", () => {
  it("returns 404 when exam routes are not mounted and keeps GET /api/v1/exams as 404 when mounted", async () => {
    const env = parseEnv({ NODE_ENV: "test" });
    const bareApp = createApp(env, { auth: testAuth() });
    const bareRes = await bareApp.request("/api/v1/exams/blueprint-candidates/extract", {
      method: "POST",
    });
    expect(bareRes.status).toBe(404);
    expect(ApiErrorResponseSchema.parse(await bareRes.json()).error.code).toBe("NOT_FOUND");

    const ctx = setupApp();
    try {
      const rootGet = await ctx.app.request("/api/v1/exams", { headers: { host: ctx.host } });
      expect(rootGet.status).toBe(404);
      expect(ApiErrorResponseSchema.parse(await rootGet.json()).error.code).toBe("NOT_FOUND");
    } finally {
      ctx.cleanup();
    }
  });

  it("enforces local-only host, origin, Sec-Fetch-Site, and intent header checks", async () => {
    const ctx = setupApp({ nodeEnv: "production" });
    try {
      const doc = saveWithFreshId(ctx.local, examples[0]!.source);
      const body = JSON.stringify({ documentId: doc.id });
      const endpoint = "/api/v1/exams/blueprint-candidates/extract";

      const cases: Array<[string, Record<string, string>]> = [
        [
          "untrusted host",
          {
            host: "evil.example",
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
          },
        ],
        [
          "dev vite host in production",
          {
            host: "127.0.0.1:5173",
            origin: "http://127.0.0.1:5173",
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
          },
        ],
        [
          "missing intent header",
          {
            host: ctx.host,
            origin: `http://${ctx.host}`,
            "content-type": "application/json",
          },
        ],
        [
          "wrong intent header",
          {
            host: ctx.host,
            origin: `http://${ctx.host}`,
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: "ingestion",
          },
        ],
        [
          "cross-origin header",
          {
            host: ctx.host,
            origin: "http://other.local:3000",
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
          },
        ],
        [
          "sec-fetch-site without origin",
          {
            host: ctx.host,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
          },
        ],
      ];

      for (const [_label, headers] of cases) {
        const res = await ctx.app.request(endpoint, { method: "POST", headers, body });
        expect(res.status).toBe(403);
        expect(res.headers.get("Cache-Control")).toBe("no-store");
        expect(ApiErrorResponseSchema.parse(await res.json()).error.code).toBe("HTTP_ERROR");
      }
    } finally {
      ctx.cleanup();
    }

    const devCtx = setupApp({ nodeEnv: "development" });
    try {
      const doc = saveWithFreshId(devCtx.local, examples[0]!.source);
      const res = await devCtx.app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: {
          host: "127.0.0.1:5173",
          origin: "http://127.0.0.1:5173",
          "content-type": "application/json",
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({ documentId: doc.id }),
      });
      expect(res.status).toBe(200);
    } finally {
      devCtx.cleanup();
    }
  });

  it("rejects wrong Content-Type, malformed JSON, oversized bodies, fabricated evidence, and non-offline modes", async () => {
    const ctx = setupApp();
    try {
      const doc = saveWithFreshId(ctx.local, examples[0]!.source);
      const endpoint = "/api/v1/exams/blueprint-candidates/extract";

      const wrongType = await ctx.app.request(endpoint, {
        method: "POST",
        headers: { ...ctx.validHeaders, "content-type": "text/plain" },
        body: JSON.stringify({ documentId: doc.id }),
      });
      expect(wrongType.status).toBe(400);
      expect(ApiErrorResponseSchema.parse(await wrongType.json()).error.code).toBe(
        "VALIDATION_ERROR",
      );

      const malformed = await ctx.app.request(endpoint, {
        method: "POST",
        headers: ctx.validHeaders,
        body: "{not-json",
      });
      expect(malformed.status).toBe(400);
      expect(ApiErrorResponseSchema.parse(await malformed.json()).error.code).toBe("INVALID_JSON");

      const empty = await ctx.app.request(endpoint, {
        method: "POST",
        headers: ctx.validHeaders,
        body: "",
      });
      expect(empty.status).toBe(400);

      const oversized = await ctx.app.request(endpoint, {
        method: "POST",
        headers: ctx.validHeaders,
        body: JSON.stringify({ documentId: doc.id, pad: "x".repeat(5000) }),
      });
      expect(oversized.status).toBe(413);
      expect(ApiErrorResponseSchema.parse(await oversized.json()).error.code).toBe("HTTP_ERROR");

      const invalidPayloads: unknown[] = [
        {},
        { documentId: "not-a-uuid" },
        { documentId: doc.id, mode: "gemini" },
        { documentId: doc.id, mode: "ai" },
        { documentId: doc.id, source: doc },
        { documentId: doc.id, segments: [{ id: randomUUID(), text: "Q1 [999 marks]" }] },
        { documentId: doc.id, structuralSources: { sources: [] } },
        { documentId: doc.id, evidence: "fabricated" },
      ];
      for (const payload of invalidPayloads) {
        const res = await ctx.app.request(endpoint, {
          method: "POST",
          headers: ctx.validHeaders,
          body: JSON.stringify(payload),
        });
        expect(res.status).toBe(400);
        expect(ApiErrorResponseSchema.parse(await res.json()).error.code).toBe("VALIDATION_ERROR");
      }
    } finally {
      ctx.cleanup();
    }
  });

  it("extracts representative persisted papers offline with zero network calls and zero DB writes", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("unexpected outbound network dispatch");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const ctx = setupApp();
    try {
      const targetKeys = new Set(["S1", "S2", "S4", "S5", "S6", "S7", "S8"]);
      const selected = examples.filter((example) => targetKeys.has(example.key));
      expect(selected).toHaveLength(targetKeys.size);

      for (const example of selected) {
        const saved = saveWithFreshId(ctx.local, example.source);
        const res = await ctx.app.request("/api/v1/exams/blueprint-candidates/extract", {
          method: "POST",
          headers: ctx.validHeaders,
          body: JSON.stringify({ documentId: saved.id.toUpperCase(), mode: "offline" }),
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("Cache-Control")).toBe("no-store");
        const parsed = ExamBlueprintExtractionResponseSchema.parse(await res.json());
        expect(parsed.mode).toBe("offline");
        expect(ExamBlueprintCandidateSchema.parse(parsed.candidate)).toEqual(parsed.candidate);
        expect(parsed.candidate.structuralSourceReferences[0]?.documentId.toLowerCase()).toBe(
          saved.id.toLowerCase(),
        );
        expect(ctx.local.repositories.blueprints.get(parsed.candidate.id)).toBeUndefined();
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      ctx.cleanup();
    }
  });

  it("maps missing, unusable, native-less, and oversized sources to 404/422", async () => {
    const ctx = setupApp();
    try {
      const endpoint = "/api/v1/exams/blueprint-candidates/extract";

      const missing = await ctx.app.request(endpoint, {
        method: "POST",
        headers: ctx.validHeaders,
        body: JSON.stringify({ documentId: randomUUID() }),
      });
      expect(missing.status).toBe(404);
      expect(ApiErrorResponseSchema.parse(await missing.json()).error.code).toBe("NOT_FOUND");

      const unusableDoc = SourceDocumentSchema.parse({
        id: randomUUID(),
        fileName: "scan.pdf",
        format: "pdf",
        status: "unusable",
        segments: [],
        warnings: [{ code: "NO_USABLE_TEXT", message: "No readable text." }],
      });
      asTestOwner(ctx.local, () => ctx.local.repositories.sources.save(unusableDoc));
      const unusableRes = await ctx.app.request(endpoint, {
        method: "POST",
        headers: ctx.validHeaders,
        body: JSON.stringify({ documentId: unusableDoc.id }),
      });
      expect(unusableRes.status).toBe(422);
      expect(ApiErrorResponseSchema.parse(await unusableRes.json()).error.message).toMatch(
        /unusable/i,
      );

      const equationEvidence: SourceSegmentEvidence = {
        segmentId: "11111111-1111-4111-8111-111111111119",
        origin: "native",
        kind: "equation",
        equation: { displayText: "E = mc^2", isApproximate: false },
        provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
      };
      const nonTextDoc = SourceDocumentSchema.parse({
        id: randomUUID(),
        fileName: "equations-only.pdf",
        format: "pdf",
        status: "ready",
        segments: [
          {
            id: equationEvidence.segmentId,
            text: projectSourceSegmentText(equationEvidence),
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
        ],
        warnings: [],
        ingestion: {
          version: 1,
          segmentEvidence: [equationEvidence],
          visualAssets: [],
          auxiliaryContent: [],
          unresolvedVisuals: [],
        },
      });
      asTestOwner(ctx.local, () => ctx.local.repositories.sources.save(nonTextDoc));
      const nonTextRes = await ctx.app.request(endpoint, {
        method: "POST",
        headers: ctx.validHeaders,
        body: JSON.stringify({ documentId: nonTextDoc.id }),
      });
      expect(nonTextRes.status).toBe(422);
      expect(ApiErrorResponseSchema.parse(await nonTextRes.json()).error.message).toMatch(
        /native evidence/i,
      );

      const oversizedDoc = saveWithFreshId(ctx.local, paper(["A".repeat(25_000)]));
      const oversizedRes = await ctx.app.request(endpoint, {
        method: "POST",
        headers: ctx.validHeaders,
        body: JSON.stringify({ documentId: oversizedDoc.id }),
      });
      expect(oversizedRes.status).toBe(422);
      expect(ApiErrorResponseSchema.parse(await oversizedRes.json()).error.message).toMatch(
        /24,000/,
      );
    } finally {
      ctx.cleanup();
    }
  });

  it("handles cancellation, timeout, concurrency limits, INVALID_OUTPUT, and sanitized 500 errors", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const endpoint = "/api/v1/exams/blueprint-candidates/extract";

    // Cancellation & timeout
    const slowCtx = setupApp({
      timeoutMs: 40,
      maxConcurrentExtractions: 1,
      extractBlueprint: (_refs, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            reject(new ServiceError("CANCELLED", "Cancelled"));
          });
        }),
    });
    try {
      const doc = saveWithFreshId(slowCtx.local, examples[0]!.source);
      const firstPromise = slowCtx.app.request(endpoint, {
        method: "POST",
        headers: slowCtx.validHeaders,
        body: JSON.stringify({ documentId: doc.id }),
      });
      // Yield a tick so the first request finishes reading its body and enters extraction.
      await new Promise((resolve) => setTimeout(resolve, 10));
      const busyRes = await slowCtx.app.request(endpoint, {
        method: "POST",
        headers: slowCtx.validHeaders,
        body: JSON.stringify({ documentId: doc.id }),
      });
      expect(busyRes.status).toBe(409);

      const timedOut = await firstPromise;
      expect(timedOut.status).toBe(408);
      expect(ApiErrorResponseSchema.parse(await timedOut.json()).error.message).toMatch(
        /time limit/i,
      );

      const abortController = new AbortController();
      abortController.abort();
      const preAborted = await slowCtx.app.request(
        new Request(`http://${slowCtx.host}${endpoint}`, {
          method: "POST",
          headers: slowCtx.validHeaders,
          body: JSON.stringify({ documentId: doc.id }),
          signal: abortController.signal,
        }),
      );
      expect(preAborted.status).toBe(408);
    } finally {
      slowCtx.cleanup();
    }

    // INVALID_OUTPUT
    const invalidOutCtx = setupApp({
      extractBlueprint: async () => {
        throw new ServiceError(
          "INVALID_OUTPUT",
          "The extracted candidate exceeds the 256 KiB output limit.",
        );
      },
    });
    try {
      const doc = saveWithFreshId(invalidOutCtx.local, examples[0]!.source);
      const res = await invalidOutCtx.app.request(endpoint, {
        method: "POST",
        headers: invalidOutCtx.validHeaders,
        body: JSON.stringify({ documentId: doc.id }),
      });
      expect(res.status).toBe(422);
      expect(ApiErrorResponseSchema.parse(await res.json()).error.message).toMatch(/256 KiB/);
    } finally {
      invalidOutCtx.cleanup();
    }

    // Sanitized 500
    const secret = "SECRET_SQLITE_PATH_DO_NOT_LEAK";
    const errCtx = setupApp({
      extractBlueprint: async () => {
        throw new Error(secret);
      },
    });
    try {
      const doc = saveWithFreshId(errCtx.local, examples[0]!.source);
      const res = await errCtx.app.request(endpoint, {
        method: "POST",
        headers: errCtx.validHeaders,
        body: JSON.stringify({ documentId: doc.id }),
      });
      expect(res.status).toBe(500);
      const parsed = ApiErrorResponseSchema.parse(await res.json());
      expect(parsed.error.code).toBe("INTERNAL_ERROR");
      expect(parsed.error.message).not.toContain(secret);
      expect(consoleErrorSpy).toHaveBeenCalled();
    } finally {
      errCtx.cleanup();
    }
  });
});
