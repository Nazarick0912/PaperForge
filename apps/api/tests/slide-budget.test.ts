import { DatabaseSync } from "node:sqlite";
import { SourceDocumentSchema } from "@paperforge/shared";
import { afterEach, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config/env.js";
import { createUsageLedgerRepository } from "../src/infrastructure/database/index.js";
import { migrate } from "../src/infrastructure/database/migrations.js";
import { createSlideGenerationRoutes } from "../src/modules/slides/generation-routes.js";
import {
  createGuardedGeminiSlideTransport,
  slideOutputTokens,
} from "../src/services/ai/gemini-slide-transport.js";

afterEach(() => vi.unstubAllGlobals());

it("checks task allocations against an injected model ceiling before dispatch", () => {
  const deck = { operation: "deck", batchCount: 1, slideCount: 2 } as const;
  expect(slideOutputTokens({}, 512)).toBe(512);
  expect(slideOutputTokens(deck, 1792)).toBe(1792);
  expect(slideOutputTokens({ ...deck, operation: "revision" }, 1792)).toBe(1152);
  expect(() => slideOutputTokens(deck, 1791)).toThrow(/model limit/);
  expect(() => slideOutputTokens({ ...deck, operation: "revision" }, 1024)).toThrow(/model limit/);
  expect(() => slideOutputTokens({ ...deck, slideCount: 61 }, 65536)).toThrow(/valid number/);
  expect(slideOutputTokens({ ...deck, slideCount: 60 }, 65536)).toBeLessThan(24576);
});

// Exercise the actual guard, transactions and HTTP route without importing files
// or synchronously flushing a temporary database during the budget assertion.
it("uses the same combined token limit for dispatch and the ledger, then checks remaining monthly funds", async ({
  onTestFinished,
}) => {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  const ledger = createUsageLedgerRepository(db);
  const document = SourceDocumentSchema.parse({
    id: crypto.randomUUID(),
    fileName: "lesson.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments: [
      { id: crypto.randomUUID(), text: "A cache speeds up repeated access. Space is limited." },
    ],
  });
  const env = parseEnv({
    NODE_ENV: "production",
    AI_PROVIDER: "gemini",
    GEMINI_API_KEY: crypto.randomUUID(),
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
    PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED: "true",
    PAPERFORGE_AI_USD_TO_MYR: "4.5",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "7138400",
  });
  const slides = ["Repeated access", "Limited capacity"].map((title, index) => ({
    id: index + 1,
    section: "Caching",
    title,
    layout: "titleAndContent",
    points: [document.segments[0]!.text],
    refs: [1],
  }));
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json({
      modelVersion: "gemini-4-hydrogen",
      candidates: [
        {
          content: { role: "model", parts: [{ text: JSON.stringify({ slides }) }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata: {
        promptTokenCount: 120,
        cachedContentTokenCount: 0,
        candidatesTokenCount: 40,
        thoughtsTokenCount: 10,
        totalTokenCount: 170,
      },
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const routes = createSlideGenerationRoutes(env, {
    sources: { get: () => ({ document, originalFileKey: null }) },
    transport: createGuardedGeminiSlideTransport({
      apiKey: env.GEMINI_API_KEY!,
      usdToMyrRate: 4.5,
      availableMonthlyBudgetMicroMyr: 7_138_400,
      ledger,
    }),
  });
  const send = (title: string) =>
    routes.request("/generate-deck", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "127.0.0.1:3000",
        origin: "http://127.0.0.1:3000",
        "X-PaperForge-Intent": "slide-authoring",
      },
      body: JSON.stringify({
        mode: "funded",
        sendExtractedText: true,
        acceptPartial: false,
        config: { title, targetSlideCount: 2, sourceReferences: [{ documentId: document.id }] },
      }),
    });
  expect((await send("Cache lesson")).status).toBe(200);
  expect(
    JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).generationConfig.maxOutputTokens,
  ).toBe(1792);
  expect((await send("Another lesson")).status).toBe(503);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(
    ledger.listForOperationAndMonth("slide-generation", new Date().toISOString().slice(0, 7)),
  ).toMatchObject([{ reservedMicroMyr: 7_138_368, accountingState: "measured" }]);
});
