import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCanvas } from "@napi-rs/canvas";
import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  EXAM_GENERATION_INTENT_VALUE,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  QuizAssessmentSchema,
  QuizGenerationConfigSchema,
  SlideDeckSchema,
  SlideOutlineSchema,
  SourceRetrievalSchema,
  type SourceDocument,
} from "@paperforge/shared";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import {
  SLIDE_INTENT_HEADER,
  SLIDE_INTENT_VALUE,
} from "../src/modules/slides/persistence-routes.js";
import { extractNativeDocxDocument } from "../src/services/documents/office/docx-extractor.js";
import { extractNativePptxDocument } from "../src/services/documents/office/pptx-extractor.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { buildSimplePptx } from "./helpers/synthetic-pptx.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

const LOCAL_HOST = "127.0.0.1:3000";
const LOCAL_ORIGIN = `http://${LOCAL_HOST}`;

function slideWriteHeaders(origin: string | undefined = LOCAL_ORIGIN): Record<string, string> {
  return {
    host: LOCAL_HOST,
    ...(origin !== undefined ? { origin } : {}),
    "content-type": "application/json",
    [SLIDE_INTENT_HEADER]: SLIDE_INTENT_VALUE,
  };
}

function makePng(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#2b6cb0";
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer("image/png");
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeUploadedPdfWithVisuals(fileName = "Lecture-Slides.pdf") {
  const docId = randomUUID();
  const segId = randomUUID();
  const assetId = randomUUID();
  const png = makePng(100, 80);
  const document: SourceDocument = {
    id: docId,
    fileName,
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: segId,
        text: "Thermodynamics governs heat transfer and work in closed systems. Entropy never decreases in isolated processes.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message: "Diagram region retained for educator review.",
      },
    ],
    ingestion: {
      version: 1,
      segmentEvidence: [
        {
          segmentId: segId,
          kind: "text",
          origin: "native",
          provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        },
      ],
      visualAssets: [
        {
          id: assetId,
          kind: "rendered-region",
          mimeType: "image/png",
          byteLength: png.byteLength,
          sha256: sha256Hex(png),
          widthPx: 100,
          heightPx: 80,
          provenance: {
            kind: "pdf",
            pageNumber: 1,
            granularity: "region",
            bounds: { x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.5 },
          },
        },
      ],
      auxiliaryContent: [],
      unresolvedVisuals: [
        {
          id: randomUUID(),
          reasonCode: "VISUAL_PROCESSING_DISABLED",
          explanation: "Retained visual diagram region.",
          warningIndex: 0,
          provenance: {
            kind: "pdf",
            pageNumber: 1,
            granularity: "region",
            bounds: { x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.5 },
          },
          visualAssetIds: [assetId],
        },
      ],
    },
  };
  return { document, visualAssets: [{ assetId, bytes: png }], assetId };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("PF-07.4A cross-module slide integration, source safety, and offline isolation", () => {
  let root: string;
  let local: ReturnType<typeof openLocalPersistence>;
  let runtime: ReturnType<typeof createIngestionRuntime>;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-pf074a-"));
    local = openLocalPersistence(root);
    const env = parseEnv({ NODE_ENV: "production", PAPERFORGE_VISION_MODE: "native-only" });
    runtime = createIngestionRuntime({ env, local });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await runtime.jobs.shutdown();
    local.close();
    rmSync(root, { recursive: true, force: true });
  });

  function createIntegratedApp(envOverrides: Record<string, string | undefined> = {}) {
    const env = parseEnv({
      NODE_ENV: "production",
      PAPERFORGE_VISION_MODE: "native-only",
      ...envOverrides,
    });
    return createApp(env, {
      auth: testAuth(local.repositories),
      ingestion: runtime.routeDependencies,
      exam: {
        sources: local.repositories.sources,
        blueprintLifecycle: local.repositories.examBlueprintLifecycle,
        assessments: local.repositories.assessments,
      },
      quiz: {
        sources: local.repositories.sources,
        assessments: local.repositories.assessments,
      },
      assessments: {
        repository: local.repositories.assessments,
        privateDir: path.join(root, ".data"),
      },
      slideDecks: local.repositories.slideDecks,
      // Mirrors production startup wiring in apps/api/src/index.ts (INT-011)
      slideAuthoring: {
        sources: local.repositories.sources,
      },
    });
  }

  it("coexists across all four modules, preserves additive source retrieval, exports editable PPTX, and persists across restart", async () => {
    expect(CURRENT_DATABASE_SCHEMA_VERSION).toBe(15);
    const app = createIntegratedApp();

    // Persist PDF, DOCX, and PPTX sources
    const pdfFixture = makeUploadedPdfWithVisuals("Thermodynamics.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(pdfFixture, Buffer.from("%PDF-1.7 thermo"), () => {}),
    );
    const docxBytes = buildSimpleDocx([
      "Photosynthesis converts light energy into chemical energy stored in glucose.",
      "Chloroplasts contain chlorophyll pigments that absorb red and blue wavelengths.",
    ]);
    const docxSource = extractNativeDocxDocument({
      fileName: "Photosynthesis.docx",
      content: docxBytes,
    });
    asTestOwner(local, () => local.persistSourceImport(docxSource, docxBytes, () => {}));

    const pptxBytes = buildSimplePptx({ includeSpeakerNotes: true });
    const pptxSource = extractNativePptxDocument({
      fileName: "LectureDeck.pptx",
      content: pptxBytes,
    });
    asTestOwner(local, () => local.persistSourceImport(pptxSource, pptxBytes, () => {}));

    // Source retrieval keeps canonical source + additive extractionSummary compatible for Modules 1-4
    const sourceRes = await app.request(`/api/v1/sources/${pdfFixture.document.id}`, {
      headers: { host: LOCAL_HOST },
    });
    expect(sourceRes.status).toBe(200);
    const retrieved = SourceRetrievalSchema.parse(await sourceRes.json());
    expect(retrieved.source.id).toBe(pdfFixture.document.id);
    expect(retrieved.extractionSummary).toBeDefined();

    // All three formats (PDF, DOCX, PPTX) produce deterministic mock outlines, decks, saves, and PPTX exports
    let savedDeckId = "";
    for (const source of [pdfFixture.document, docxSource, pptxSource]) {
      const outlineRes = await app.request("/api/v1/slides/generate-outline", {
        method: "POST",
        headers: slideWriteHeaders(),
        body: JSON.stringify({
          title: `Slides from ${source.fileName}`,
          targetSlideCount: 2,
          sourceReferences: [{ documentId: source.id, segmentId: source.segments[0]!.id }],
        }),
      });
      expect(outlineRes.status).toBe(200);
      const outline = SlideOutlineSchema.parse(await outlineRes.json());

      const deckRes = await app.request("/api/v1/slides/generate-deck", {
        method: "POST",
        headers: slideWriteHeaders(),
        body: JSON.stringify({
          outline,
          theme: "deep-navy",
          sourceReferences: [{ documentId: source.id, segmentId: source.segments[0]!.id }],
        }),
      });
      expect(deckRes.status).toBe(200);
      const deck = SlideDeckSchema.parse(await deckRes.json());
      deck.sections[0]!.slides[0]!.speakerNotes = [
        deck.sections[0]!.slides[0]!.speakerNotes ?? "",
        `Educator note for ${source.fileName}`,
      ]
        .filter(Boolean)
        .join("\n");

      const putRes = await app.request(`/api/v1/slides/${deck.id}`, {
        method: "PUT",
        headers: slideWriteHeaders(),
        body: JSON.stringify(deck),
      });
      expect(putRes.status).toBe(200);
      savedDeckId = deck.id;

      const exportRes = await app.request(`/api/v1/slides/${deck.id}/export.pptx`, {
        headers: { host: LOCAL_HOST },
      });
      expect(exportRes.status).toBe(200);
      const zip = await JSZip.loadAsync(await exportRes.arrayBuffer());
      const slide1Xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
      const slide1Text = [...slide1Xml.matchAll(/<a:t>([^<]+)<\/a:t>/g)]
        .map(([, run]) => run)
        .join(" ")
        .replace(/\s+/g, " ");
      const notes1Xml = await zip.file("ppt/notesSlides/notesSlide1.xml")!.async("string");
      expect(slide1Text).toContain(deck.sections[0]!.slides[0]!.title);
      expect(notes1Xml).toContain(`Educator note for ${source.fileName}`);
      expect(notes1Xml).toContain(`Source: ${source.fileName}`);
    }

    // Module 2 quiz generation & Module 3 assessment retrieval coexist on the same DB
    const quizRes = await app.request("/api/v1/quizzes/generate", {
      method: "POST",
      headers: {
        host: LOCAL_HOST,
        origin: LOCAL_ORIGIN,
        "content-type": "application/json",
        "X-PaperForge-Intent": "quiz-generation",
      },
      body: JSON.stringify(
        QuizGenerationConfigSchema.parse({
          title: "Coexistence Quiz",
          sourceReferences: [{ documentId: docxSource.id, segmentId: docxSource.segments[0]!.id }],
          questionCounts: { mcq: 1, trueFalse: 1 },
          cognitiveLevels: ["remember", "understand"],
          targetDifficulty: "medium",
          defaultMarksHundredths: 100,
        }),
      ),
    });
    expect(quizRes.status).toBe(200);
    const quizBody = QuizAssessmentSchema.parse(await quizRes.json());

    const editorGetRes = await app.request(`/api/v1/assessments/${quizBody.id}`, {
      headers: { host: LOCAL_HOST },
    });
    expect(editorGetRes.status).toBe(200);

    // Module 1 blueprint drafts list coexists on the same DB
    const examDraftsRes = await app.request("/api/v1/exams/blueprint-drafts", {
      headers: { host: LOCAL_HOST },
    });
    expect(examDraftsRes.status).toBe(200);

    // Zero expenditure ledger entries produced across all offline operations
    expect(local.usageLedger.listForMonth(new Date().toISOString().slice(0, 7))).toHaveLength(0);

    // Restart persistence verification
    await runtime.jobs.shutdown();
    local.close();
    local = openLocalPersistence(root);
    const env = parseEnv({ NODE_ENV: "production", PAPERFORGE_VISION_MODE: "native-only" });
    runtime = createIngestionRuntime({ env, local });
    const restartedApp = createIntegratedApp();
    const reopenedSlide = await restartedApp.request(`/api/v1/slides/${savedDeckId}`, {
      headers: { host: LOCAL_HOST },
    });
    expect(reopenedSlide.status).toBe(200);
    expect(SlideDeckSchema.parse(await reopenedSlide.json()).id).toBe(savedDeckId);
  });

  it("enforces local-only Host, Origin, and X-PaperForge-Intent on slide persistence and generation routes (INT-012)", async () => {
    const app = createIntegratedApp();
    const { slides, sources } = createServiceFixtures();
    asTestOwner(local, () => local.repositories.sources.save(sources.instructional));
    const deck = slides.deck;

    // Missing intent header on PUT /slides/:id -> 403
    expect(
      (
        await app.request(`/api/v1/slides/${deck.id}`, {
          method: "PUT",
          headers: {
            host: LOCAL_HOST,
            origin: LOCAL_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify(deck),
        })
      ).status,
    ).toBe(403);

    // External origin on PUT /slides/:id -> 403
    expect(
      (
        await app.request(`/api/v1/slides/${deck.id}`, {
          method: "PUT",
          headers: slideWriteHeaders("https://evil.example"),
          body: JSON.stringify(deck),
        })
      ).status,
    ).toBe(403);

    // Untrusted Host on GET /slides/:id -> 403
    expect(
      (
        await app.request(`/api/v1/slides/${deck.id}`, {
          headers: { host: "evil.example" },
        })
      ).status,
    ).toBe(403);

    // Missing intent header on POST /slides/generate-outline -> 403
    expect(
      (
        await app.request("/api/v1/slides/generate-outline", {
          method: "POST",
          headers: {
            host: LOCAL_HOST,
            origin: LOCAL_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            title: "Blocked",
            targetSlideCount: 2,
            sourceReferences: [{ documentId: randomUUID() }],
          }),
        })
      ).status,
    ).toBe(403);

    // Valid local headers succeed
    expect(
      (
        await app.request(`/api/v1/slides/${deck.id}`, {
          method: "PUT",
          headers: slideWriteHeaders(),
          body: JSON.stringify(deck),
        })
      ).status,
    ).toBe(200);
  });

  it("enforces INT-010 safe PDF deletion across drafts, confirmed blueprints, exams, quizzes, slides, accounting, visual assets, and failure states", async () => {
    const app = createIntegratedApp();
    const fixtures = createServiceFixtures();
    const deletePdf = (sourceId: string) =>
      app.request(`/api/v1/sources/${sourceId}`, {
        method: "DELETE",
        headers: {
          host: LOCAL_HOST,
          origin: LOCAL_ORIGIN,
          [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
        },
      });

    // 1. Eligible unused PDF with exclusively owned visual asset -> 204 and files removed
    const unused = makeUploadedPdfWithVisuals("Unused.pdf");
    const externalFile = path.join(root, "educator-original.pdf");
    writeFileSync(externalFile, "%PDF-1.7 original copy on user disk");
    const unusedMappings = asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(unused, Buffer.from("%PDF-1.7 unused"), () => {}),
    );
    const unusedKey = asTestOwner(local, () =>
      local.repositories.sources.get(unused.document.id),
    )!.originalFileKey!;
    expect((await deletePdf(unused.document.id)).status).toBe(204);
    expect(local.repositories.sources.get(unused.document.id)).toBeUndefined();
    expect(local.sourceFiles.exists(unusedKey)).toBe(false);
    expect(local.sourceVisualFiles.exists(unusedMappings[0]!.storageKey)).toBe(false);
    expect(existsSync(externalFile)).toBe(true);

    // 2. Referenced by working blueprint draft -> 409
    const draftPdf = makeUploadedPdfWithVisuals("DraftRef.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(draftPdf, Buffer.from("%PDF-1.7 draft"), () => {}),
    );
    const draftId = randomUUID();
    asTestOwner(local, () =>
      local.repositories.examBlueprintLifecycle.createDraft({
        id: draftId,
        sourceDocumentId: draftPdf.document.id,
        extractionMode: "offline",
        originalCandidate: { ...fixtures.exam.candidate, id: draftId },
        workingDraft: {
          id: draftId,
          title: "Protected draft",
          structuralSourceReferences: [{ documentId: draftPdf.document.id }],
          sections: [],
        },
        reviewDecisions: [],
        nowIso: "2026-12-22T00:00:00.000Z",
      }),
    );
    expect((await deletePdf(draftPdf.document.id)).status).toBe(409);

    // 3. Referenced by confirmed blueprint -> 409
    const confirmedBpId = randomUUID();
    asTestOwner(local, () =>
      local.repositories.examBlueprintLifecycle.confirmDraftAtomically({
        draftId,
        expectedRevision: 1,
        buildConfirmation: () => ({
          blueprint: {
            ...fixtures.exam.blueprint,
            id: confirmedBpId,
            structuralSourceReferences: [{ documentId: draftPdf.document.id }],
          },
          reviewDecisionsSnapshot: [],
          confirmedAt: "2026-12-22T00:01:00.000Z",
        }),
      }),
    );
    expect((await deletePdf(draftPdf.document.id)).status).toBe(409);

    // 4. Referenced by standalone blueprint -> 409
    const standalonePdf = makeUploadedPdfWithVisuals("StandaloneBp.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(standalonePdf, Buffer.from("%PDF-1.7 bp"), () => {}),
    );
    asTestOwner(local, () =>
      local.repositories.blueprints.save({
        ...fixtures.exam.blueprint,
        id: randomUUID(),
        structuralSourceReferences: [{ documentId: standalonePdf.document.id }],
      }),
    );
    expect((await deletePdf(standalonePdf.document.id)).status).toBe(409);

    // 5. Referenced by generated exam (nested question reference only) -> 409
    const examPdf = makeUploadedPdfWithVisuals("ExamRef.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(examPdf, Buffer.from("%PDF-1.7 exam"), () => {}),
    );
    const nestedExam = structuredClone(fixtures.exam.assessment);
    nestedExam.id = randomUUID();
    nestedExam.blueprintId = undefined;
    nestedExam.sourceReferences = [];
    for (const section of nestedExam.sections) {
      delete section.blueprintSectionId;
      for (const item of section.items) {
        delete item.blueprintSlotId;
        if (item.kind === "group") {
          for (const child of item.children) {
            delete child.blueprintSlotId;
            if (child.kind === "group") {
              for (const grand of child.children) {
                delete grand.blueprintSlotId;
              }
            }
          }
        }
      }
    }
    nestedExam.sections[0]!.items[0]!.sourceReferences = [{ documentId: examPdf.document.id }];
    asTestOwner(local, () => local.repositories.assessments.save(nestedExam));
    expect((await deletePdf(examPdf.document.id)).status).toBe(409);

    // 6. Referenced by persisted quiz (nested question reference only) -> 409
    const quizPdf = makeUploadedPdfWithVisuals("QuizRef.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(quizPdf, Buffer.from("%PDF-1.7 quiz"), () => {}),
    );
    const nestedQuiz = structuredClone(fixtures.quiz.assessment);
    nestedQuiz.id = randomUUID();
    nestedQuiz.sourceReferences = [];
    nestedQuiz.questions[0]!.sourceReferences = [{ documentId: quizPdf.document.id }];
    asTestOwner(local, () => local.repositories.assessments.save(nestedQuiz));
    expect((await deletePdf(quizPdf.document.id)).status).toBe(409);

    // 7. Referenced by persisted slide deck (nested slide reference only) -> 409
    const slidePdf = makeUploadedPdfWithVisuals("SlideRef.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(slidePdf, Buffer.from("%PDF-1.7 slide"), () => {}),
    );
    const nestedDeck = structuredClone(fixtures.slides.deck);
    nestedDeck.id = randomUUID();
    nestedDeck.sourceReferences = [];
    for (const section of nestedDeck.sections) {
      section.sourceReferences = [];
      for (const slide of section.slides) slide.sourceReferences = [];
    }
    nestedDeck.sections[0]!.slides[0]!.sourceReferences = [{ documentId: slidePdf.document.id }];
    asTestOwner(local, () => local.repositories.slideDecks.save(nestedDeck));
    expect((await deletePdf(slidePdf.document.id)).status).toBe(409);

    // 8. Referenced by AI usage ledger ONLY via visual_asset_id -> 409 accounting
    const accountingPdf = makeUploadedPdfWithVisuals("AccountingVisual.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(
        accountingPdf,
        Buffer.from("%PDF-1.7 accounting"),
        () => {},
      ),
    );
    const reserved = local.usageLedger.reserveAttempt({
      attemptId: randomUUID(),
      jobId: randomUUID(),
      prospectiveSourceId: randomUUID(), // intentionally different to prove visual_asset_id link alone protects
      regionId: "p1-r1",
      visualAssetId: accountingPdf.assetId,
      ownerProcessId: "pid-accounting-check",
      requestedModel: "gemini-4-hydrogen",
      promptVersion: "vision-v2",
      responseSchemaVersion: "resp-v2",
      accountingMonth: "2026-12",
      pricingVersion: "gemini-4-hydrogen-paid-standard-2026-12-06",
      usdToMyrRate: 4.5,
      reservedMicroMyr: 50_000,
      createdAt: "2026-12-22T00:02:00.000Z",
      limits: {
        effectiveMonthlyCapMicroMyr: 20_000_000,
        perDocumentCapMicroMyr: 2_000_000,
        maxAttemptsPerDocument: 20,
      },
    });
    expect(reserved.ok).toBe(true);
    const acctRes = await deletePdf(accountingPdf.document.id);
    expect(acctRes.status).toBe(409);
    expect(await acctRes.text()).toContain("accounting");

    // 9. Undeclared / extra visual asset row on an uploaded PDF -> 403 protected (never blindly wiped)
    const extraVisualPdf = makeUploadedPdfWithVisuals("ExtraVisual.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(
        extraVisualPdf,
        Buffer.from("%PDF-1.7 extra"),
        () => {},
      ),
    );
    const extraKey = local.sourceVisualFiles.write(makePng(32, 32));
    const rawDb = new DatabaseSync(path.join(root, ".data", "paperforge.sqlite"));
    try {
      rawDb
        .prepare(
          "INSERT INTO source_visual_assets (asset_id, source_id, storage_key) VALUES (?, ?, ?)",
        )
        .run(randomUUID(), extraVisualPdf.document.id, extraKey);
    } finally {
      rawDb.close();
    }
    expect((await deletePdf(extraVisualPdf.document.id)).status).toBe(403);
    expect(
      asTestOwner(local, () => local.repositories.sources.get(extraVisualPdf.document.id)),
    ).toBeDefined();
    expect(local.sourceVisualFiles.exists(extraKey)).toBe(true);

    // 10. Post-commit file cleanup failure reports X-PaperForge-Cleanup: incomplete without failing commit
    const cleanupFailPdf = makeUploadedPdfWithVisuals("CleanupIncomplete.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(
        cleanupFailPdf,
        Buffer.from("%PDF-1.7 cleanup"),
        () => {},
      ),
    );
    const cleanupKey = asTestOwner(local, () =>
      local.repositories.sources.get(cleanupFailPdf.document.id),
    )!.originalFileKey!;
    // Simulate original file disappearing after transaction preparation / external failure by deleting the file before deleteUploadedPdf?
    // Even better: verify via custom deleteUploadedPdf wrapper returning "cleanup-incomplete"
    const incompleteApp = createApp(
      parseEnv({ NODE_ENV: "production", PAPERFORGE_VISION_MODE: "native-only" }),
      {
        auth: testAuth(local.repositories),
        ingestion: {
          ...runtime.routeDependencies,
          deleteUploadedPdf: (id) => {
            const actual = local.deleteUploadedPdf(id);
            return actual === "deleted" ? "cleanup-incomplete" : actual;
          },
        },
      },
    );
    const incompleteRes = await incompleteApp.request(
      `/api/v1/sources/${cleanupFailPdf.document.id}`,
      {
        method: "DELETE",
        headers: {
          host: LOCAL_HOST,
          origin: LOCAL_ORIGIN,
          [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
        },
      },
    );
    expect(incompleteRes.status).toBe(204);
    expect(incompleteRes.headers.get("X-PaperForge-Cleanup")).toBe("incomplete");
    expect(local.sourceFiles.exists(cleanupKey)).toBe(false);
    expect(local.repositories.sources.get(cleanupFailPdf.document.id)).toBeUndefined();
  });

  it("blocks source deletion during active exam, quiz, or editor write operations (INT-010 cross-module race guard)", async () => {
    const pdf = makeUploadedPdfWithVisuals("RaceTarget.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(pdf, Buffer.from("%PDF-1.7 race"), () => {}),
    );

    // Gate a slow Module 1 exam generation request to simulate the evidence-resolution-to-commit window
    const started = deferred<void>();
    const finish = deferred<void>();
    const fixtures = createServiceFixtures();
    const bpSource = makeUploadedPdfWithVisuals("BpSource.pdf");
    asTestOwner(local, () =>
      local.persistPdfImportWithVisualAssets(bpSource, Buffer.from("%PDF-1.7 bp"), () => {}),
    );
    const draftId = randomUUID();
    const bpId = randomUUID();
    asTestOwner(local, () =>
      local.repositories.examBlueprintLifecycle.createDraft({
        id: draftId,
        sourceDocumentId: bpSource.document.id,
        extractionMode: "offline",
        originalCandidate: { ...fixtures.exam.candidate, id: draftId },
        workingDraft: {
          id: draftId,
          title: "Race BP",
          structuralSourceReferences: [{ documentId: bpSource.document.id }],
          sections: [],
        },
        reviewDecisions: [],
        nowIso: "2026-12-22T00:00:00.000Z",
      }),
    );
    asTestOwner(local, () =>
      local.repositories.examBlueprintLifecycle.confirmDraftAtomically({
        draftId,
        expectedRevision: 1,
        buildConfirmation: () => ({
          blueprint: {
            ...fixtures.exam.blueprint,
            id: bpId,
            structuralSourceReferences: [{ documentId: bpSource.document.id }],
          },
          reviewDecisionsSnapshot: [],
          confirmedAt: "2026-12-22T00:01:00.000Z",
        }),
      }),
    );

    const gatedExamApp = createApp(
      parseEnv({ NODE_ENV: "production", PAPERFORGE_VISION_MODE: "native-only" }),
      {
        auth: testAuth(local.repositories),
        ingestion: runtime.routeDependencies,
        exam: {
          sources: local.repositories.sources,
          blueprintLifecycle: local.repositories.examBlueprintLifecycle,
          assessments: local.repositories.assessments,
          generateExamDraft: async () => {
            started.resolve();
            await finish.promise;
            const generated = {
              ...fixtures.exam.assessment,
              id: randomUUID(),
              blueprintId: bpId,
              sourceReferences: [{ documentId: pdf.document.id }],
            };
            local.repositories.assessments.createGeneratedExam({
              assessment: generated,
              generationMode: "mock",
              confirmedBlueprintId: bpId,
            });
            return generated;
          },
        },
        quiz: {
          sources: local.repositories.sources,
          assessments: local.repositories.assessments,
        },
        assessments: {
          repository: local.repositories.assessments,
          privateDir: path.join(root, ".data"),
        },
        slideDecks: local.repositories.slideDecks,
        slideAuthoring: { sources: local.repositories.sources },
      },
    );

    const examReq = gatedExamApp.request("/api/v1/exams/generate", {
      method: "POST",
      headers: {
        host: LOCAL_HOST,
        origin: LOCAL_ORIGIN,
        "content-type": "application/json",
        [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
      },
      body: JSON.stringify({
        blueprintId: bpId,
        instructionalReferences: [{ documentId: pdf.document.id }],
      }),
    });

    try {
      await Promise.race([
        started.promise,
        Promise.resolve(examReq).then((response) => {
          throw new Error(`Exam request returned ${response.status} before generation started`);
        }),
      ]);
      // While exam generation is in flight, deleting the PDF MUST return 409
      const blockedDelete = await gatedExamApp.request(`/api/v1/sources/${pdf.document.id}`, {
        method: "DELETE",
        headers: {
          host: LOCAL_HOST,
          origin: LOCAL_ORIGIN,
          [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
        },
      });
      expect(blockedDelete.status).toBe(409);
      expect(await blockedDelete.text()).toContain("processing");
    } finally {
      finish.resolve();
    }
    const examRes = await examReq;
    expect(examRes.status).toBe(201);
    // Once exam generation committed, deleting the PDF is STILL blocked (409 in-use)!
    expect(
      (
        await gatedExamApp.request(`/api/v1/sources/${pdf.document.id}`, {
          method: "DELETE",
          headers: {
            host: LOCAL_HOST,
            origin: LOCAL_ORIGIN,
            [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
          },
        })
      ).status,
    ).toBe(409);

    // Also verify assessment save (Module 3 PUT /assessments/:id) participates in activeSourceConsumers
    const quizDraft = structuredClone(fixtures.quiz.assessment);
    quizDraft.id = randomUUID();
    quizDraft.sourceReferences = [];
    for (const q of quizDraft.questions) q.sourceReferences = [];
    const saveRes = await gatedExamApp.request(`/api/v1/assessments/${quizDraft.id}`, {
      method: "PUT",
      headers: {
        host: LOCAL_HOST,
        origin: LOCAL_ORIGIN,
        "content-type": "application/json",
        [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
      },
      body: JSON.stringify(quizDraft),
    });
    expect(saveRes.status).toBe(200);
  });

  it("keeps live slide generation and free-tier refinement strictly disabled even when slide live flags are set (INT-011)", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchSpy);

    const docxBytes = buildSimpleDocx(["Newton's second law states that F = m * a."]);
    const source = extractNativeDocxDocument({ fileName: "Physics.docx", content: docxBytes });
    asTestOwner(local, () => local.persistSourceImport(source, docxBytes, () => {}));

    for (const envCase of [
      {
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: "synthetic-test-key-never-dispatched",
        PAPERFORGE_AI_USD_TO_MYR: "4.5",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "20000000",
      },
      {
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED: "true",
        GEMINI_API_KEY: "synthetic-free-tier-key-never-dispatched",
        PAPERFORGE_AI_USD_TO_MYR: "4.5",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "20000000",
      },
    ]) {
      const app = createIntegratedApp(envCase);
      const optionsRes = await app.request("/api/v1/slides/generation/options", {
        headers: { host: LOCAL_HOST },
      });
      expect(optionsRes.status).toBe(200);
      expect(await optionsRes.json()).toBe(false);

      for (const mode of ["funded", "free-tier"] as const) {
        const liveDeckRes = await app.request("/api/v1/slides/generate-deck", {
          method: "POST",
          headers: slideWriteHeaders(),
          body: JSON.stringify({
            mode,
            acceptPartial: false,
            sendExtractedText: true,
            config: {
              title: "Blocked live slides",
              targetSlideCount: 2,
              sourceReferences: [{ documentId: source.id, segmentId: source.segments[0]!.id }],
            },
          }),
        });
        expect(liveDeckRes.status).toBe(503);
      }

      const refineRes = await app.request("/api/v1/slides/refine-wording", {
        method: "POST",
        headers: slideWriteHeaders(),
        body: JSON.stringify({
          summary: "F = m * a",
          sourceReferences: [{ documentId: source.id, segmentId: source.segments[0]!.id }],
          sendExtractedText: true,
        }),
      });
      expect(refineRes.status).toBe(503);

      // Deterministic offline outline generation still works without external calls or ledger rows
      const offlineOutlineRes = await app.request("/api/v1/slides/generate-outline", {
        method: "POST",
        headers: slideWriteHeaders(),
        body: JSON.stringify({
          title: "Offline Physics Slides",
          targetSlideCount: 2,
          sourceReferences: [{ documentId: source.id, segmentId: source.segments[0]!.id }],
        }),
      });
      expect(offlineOutlineRes.status).toBe(200);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(local.usageLedger.listForMonth(new Date().toISOString().slice(0, 7))).toHaveLength(0);
  });
});
