import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import {
  ApiErrorResponseSchema,
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
  IngestionCapabilitiesResponseSchema,
  IngestionJobSchema,
  SourceRetrievalSchema,
  type AuthUser,
  type IngestionJob,
} from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import type { VisualExtractionPayloadV2 } from "../src/services/index.js";
import { ciTimeout } from "./helpers/ci-timeouts.js";
import {
  buildSyntheticPdf,
  makePatternedRgbImage,
  pdfImageOp,
  pdfTextOp,
} from "./helpers/synthetic-pdf.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

vi.setConfig({ testTimeout: ciTimeout(20_000) });

const SYNTHETIC_API_KEY = "paperforge-offline-http-test-key";
const INTENT_HEADERS = { [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE };

const STANDARD_USAGE = {
  promptTokenCount: 1400,
  cachedContentTokenCount: 0,
  candidatesTokenCount: 250,
  thoughtsTokenCount: 100,
  totalTokenCount: 1750,
  promptTokensDetails: [
    { modality: "TEXT", tokenCount: 350 },
    { modality: "IMAGE", tokenCount: 1050 },
  ],
  candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 250 }],
};

function makeValidTablePayload(regionId: string): VisualExtractionPayloadV2 {
  return {
    regionId,
    contentClassification: "table",
    newlyRecoveredText: [],
    handwrittenText: [],
    mathematicalExpressions: [],
    tables: [
      {
        caption: "Table 1. HTTP Test Readings",
        headers: ["Item", "Reading", "Flag"],
        rows: [
          [
            { displayText: "A1", status: "present" },
            { displayText: "20.0", status: "present" },
            { displayText: "NA", status: "present" },
          ],
        ],
      },
    ],
    observableComponents: [],
    observableRelationships: [],
    optionalInterpretation: "Synthetic test interpretation.",
    unreadableOrUncertain: [],
    extractionLimitations: [],
    chartObservations: [],
  };
}

function extractRegionId(bodyJson: Record<string, unknown>): string {
  const contents = bodyJson.contents as Array<{ parts?: Array<{ text?: string }> }> | undefined;
  const text = contents?.[0]?.parts?.find((p) => typeof p.text === "string")?.text ?? "";
  const match = /- regionId:\s*([^\r\n]+)/.exec(text);
  return match?.[1]?.trim() ?? "unknown-region";
}

function makePdfForm(bytes: Uint8Array, fileName = "hybrid.pdf"): FormData {
  const form = new FormData();
  form.append("file", new Blob([Uint8Array.from(bytes)], { type: "application/pdf" }), fileName);
  return form;
}

describe("PF-04.4-B3.3 hybrid HTTP authorization, capabilities, and private visual retrieval", () => {
  let root: string;
  let local: ReturnType<typeof openLocalPersistence>;
  let loopbackServer: http.Server;
  let loopbackBaseUrl: string;
  let loopbackRequestCount: number;
  let loopbackHandler: (bodyJson: Record<string, unknown>, res: http.ServerResponse) => void;
  let apiServer: ReturnType<typeof serve> | undefined;
  let apiOrigin: string;
  let activeRuntime: ReturnType<typeof createIngestionRuntime> | undefined;
  let signedIn: AuthUser;

  const diagram = makePatternedRgbImage("Im1", 160, 100, "diagram-mixed");
  const mixedPdf = buildSyntheticPdf([
    {
      operations: [
        pdfTextOp("Native HTTP verification paragraph.", 72, 702, 16),
        pdfImageOp("Im1", 100, 350, 350, 230),
      ],
      images: [diagram],
    },
  ]);

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "paperforge-hybrid-http-"));
    local = openLocalPersistence(root);
    loopbackRequestCount = 0;
    loopbackHandler = (bodyJson, res) => {
      const regionId = extractRegionId(bodyJson);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: JSON.stringify(makeValidTablePayload(regionId)) }],
              },
              finishReason: "STOP",
            },
          ],
          modelVersion: "gemini-4-hydrogen-2026-11",
          usageMetadata: STANDARD_USAGE,
        }),
      );
    };

    loopbackServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        loopbackRequestCount += 1;
        const raw = Buffer.concat(chunks).toString("utf8");
        const json = raw.trim().length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
        loopbackHandler(json, res);
      });
    });

    await new Promise<void>((resolve) => {
      loopbackServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = loopbackServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind loopback mock server.");
    }
    loopbackBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    if (apiServer) {
      await activeRuntime?.jobs.shutdown();
      await new Promise<void>((resolve, reject) =>
        apiServer!.close((err) => (err ? reject(err) : resolve())),
      );
      apiServer = undefined;
      activeRuntime = undefined;
    }
    await new Promise<void>((resolve, reject) =>
      loopbackServer.close((err) => (err ? reject(err) : resolve())),
    );
    local.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function startApi(mode: "native-only" | "live" = "live") {
    let app!: ReturnType<typeof createApp>;
    await new Promise<void>((resolve) => {
      apiServer = serve(
        {
          fetch: (req) => app.fetch(req),
          port: 0,
          hostname: "127.0.0.1",
          overrideGlobalObjects: false,
        },
        ({ port }) => {
          apiOrigin = `http://127.0.0.1:${port}`;
          const env = parseEnv(
            mode === "live"
              ? {
                  PORT: String(port),
                  NODE_ENV: "production",
                  PAPERFORGE_VISION_MODE: "live",
                  PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
                  GEMINI_API_KEY: SYNTHETIC_API_KEY,
                  PAPERFORGE_VISION_USD_TO_MYR: "4.5",
                  PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "30000000",
                }
              : {
                  PORT: String(port),
                  NODE_ENV: "production",
                },
          );
          activeRuntime = createIngestionRuntime({
            env,
            local,
            ...(mode === "live" ? { testVisionEndpointBaseUrl: loopbackBaseUrl } : {}),
          });
          const auth = testAuth(local.repositories);
          signedIn = auth.user;
          app = createApp(env, {
            auth: { ...auth, authenticate: () => signedIn },
            ingestion: activeRuntime.routeDependencies,
          });
          resolve();
        },
      );
    });
  }

  async function waitCompleted(
    jobId: string,
  ): Promise<Extract<IngestionJob, { status: "completed" }>> {
    const deadline = performance.now() + ciTimeout(15_000);
    let lastStatus: IngestionJob["status"] | undefined;
    while (performance.now() < deadline) {
      const res = await fetch(`${apiOrigin}/api/v1/ingestion-jobs/${jobId}`);
      expect(res.status).toBe(200);
      const job = IngestionJobSchema.parse(await res.json());
      lastStatus = job.status;
      if (job.status === "completed") return job;
      expect(job.status).not.toBe("failed");
      expect(job.status).not.toBe("cancelled");
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(
      `Timed out waiting for ingestion job ${jobId} to complete (last observed status: ${lastStatus ?? "none"}).`,
    );
  }

  it("exposes safe capabilities without secrets and rejects hybrid uploads when server is native-only", async () => {
    await startApi("native-only");

    const capRes = await fetch(`${apiOrigin}/api/v1/sources/ingestion-capabilities`);
    expect(capRes.status).toBe(200);
    expect(capRes.headers.get("cache-control")).toBe("no-store");
    const capText = await capRes.clone().text();
    expect(capText).not.toContain(SYNTHETIC_API_KEY);
    expect(capText).not.toContain(root);
    const caps = IngestionCapabilitiesResponseSchema.parse(await capRes.json());
    expect(caps.defaultMode).toBe("native-only");
    expect(caps.hybridAvailable).toBe(false);

    // Hybrid upload rejected with 503 when server does not enable live vision.
    const refused = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: {
        ...INTENT_HEADERS,
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
        [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
      },
      body: makePdfForm(mixedPdf),
    });
    expect(refused.status).toBe(503);
    expect(ApiErrorResponseSchema.safeParse(await refused.json()).success).toBe(true);
    expect(loopbackRequestCount).toBe(0);

    // Default native-only upload (omitting mode header) still works identically!
    const nativeUpload = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: INTENT_HEADERS,
      body: makePdfForm(mixedPdf),
    });
    expect(nativeUpload.status).toBe(202);
    const nativeJob = await waitCompleted(
      IngestionJobSchema.parse(await nativeUpload.json()).jobId,
    );
    const srcRes = await fetch(`${apiOrigin}/api/v1/sources/${nativeJob.sourceId}`);
    expect(srcRes.status).toBe(200);
    const srcBody = (await srcRes.json()) as Record<string, unknown>;
    expect(Object.keys(srcBody)).toEqual([
      "source",
      "readiness",
      "contentSummary",
      "overview",
      "extractionSummary",
    ]);
    expect(SourceRetrievalSchema.parse(srcBody).extractionSummary).toBeDefined();
  });

  it("rejects unauthorized hybrid requests, invalid mode headers, and cross-origin requests without dispatching inference", async () => {
    await startApi("live");

    const capRes = await fetch(`${apiOrigin}/api/v1/sources/ingestion-capabilities`);
    expect(IngestionCapabilitiesResponseSchema.parse(await capRes.json())).toEqual({
      defaultMode: "native-only",
      hybridAvailable: true,
    });

    // Missing explicit per-job external consent header -> 403.
    const missingConsent = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: {
        ...INTENT_HEADERS,
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      },
      body: makePdfForm(mixedPdf),
    });
    expect(missingConsent.status).toBe(403);
    expect(ApiErrorResponseSchema.safeParse(await missingConsent.json()).success).toBe(true);

    // Wrong consent value -> 403.
    const wrongConsent = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: {
        ...INTENT_HEADERS,
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
        [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: "yes",
      },
      body: makePdfForm(mixedPdf),
    });
    expect(wrongConsent.status).toBe(403);

    // Invalid extraction mode value -> 400.
    const badMode = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: {
        ...INTENT_HEADERS,
        [INGESTION_EXTRACTION_MODE_HEADER]: "auto",
      },
      body: makePdfForm(mixedPdf),
    });
    expect(badMode.status).toBe(400);

    // Cross-origin hybrid request -> 403.
    const badOrigin = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: {
        ...INTENT_HEADERS,
        Origin: "http://evil.example",
        [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
        [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
      },
      body: makePdfForm(mixedPdf),
    });
    expect(badOrigin.status).toBe(403);

    expect(loopbackRequestCount).toBe(0);
  });

  it("accepts another account's text-only upload while images are read, and asks a second visual upload to retry", async () => {
    let releaseVision!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseVision = resolve;
    });
    const respond = loopbackHandler;
    loopbackHandler = (bodyJson, res) => void held.then(() => respond(bodyJson, res));
    await startApi("live");
    const first = signedIn;
    const second = local.repositories.users.create({
      email: "second@example.test",
      role: "educator",
      displayName: "Second",
      passwordHash: "unusable",
    });
    const upload = (headers: Record<string, string> = {}) =>
      fetch(`${apiOrigin}/api/v1/sources/upload`, {
        method: "POST",
        headers: { ...INTENT_HEADERS, ...headers },
        body: makePdfForm(mixedPdf),
      });
    const hybrid = {
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    };
    try {
      const visual = await upload(hybrid);
      expect(visual.status).toBe(202);
      const visualJob = IngestionJobSchema.parse(await visual.json());
      await expect.poll(() => loopbackRequestCount, { timeout: ciTimeout(15_000) }).toBe(1);

      signedIn = second;
      const text = await upload();
      expect(text.status).toBe(202);
      await waitCompleted(IngestionJobSchema.parse(await text.json()).jobId);

      const busy = await upload(hybrid);
      expect(busy.status).toBe(409);
      expect(busy.headers.get("retry-after")).toBe("5");
      expect(ApiErrorResponseSchema.parse(await busy.json()).error.code).toBe("INGESTION_BUSY");
      const url = `${apiOrigin}/api/v1/ingestion-jobs/${visualJob.jobId}`;
      expect((await fetch(url)).status).toBe(404);
      expect((await fetch(url, { method: "DELETE", headers: INTENT_HEADERS })).status).toBe(404);

      signedIn = first;
      expect(await (await fetch(url)).json()).toMatchObject({ status: "extracting-visuals" });
      releaseVision();
      await waitCompleted(visualJob.jobId);
      signedIn = second;
      const retried = await upload(hybrid);
      expect(retried.status).toBe(202);
      await waitCompleted(IngestionJobSchema.parse(await retried.json()).jobId);
    } finally {
      releaseVision();
    }
  });

  it("serves verified source-scoped PNG assets, rejects cross-source/malformed requests, and safely handles tampered or missing private files", async () => {
    await startApi("live");

    const hybridHeaders = {
      ...INTENT_HEADERS,
      Origin: apiOrigin,
      [INGESTION_EXTRACTION_MODE_HEADER]: "hybrid",
      [INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER]: INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    };

    // Upload Source A and Source B.
    const resA = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: hybridHeaders,
      body: makePdfForm(mixedPdf, "source-a.pdf"),
    });
    expect(resA.status).toBe(202);
    const jobA = await waitCompleted(IngestionJobSchema.parse(await resA.json()).jobId);
    expect(jobA.mode).toBe("hybrid");
    expect(jobA.accountingSummary?.state).toBe("measured");

    const resB = await fetch(`${apiOrigin}/api/v1/sources/upload`, {
      method: "POST",
      headers: hybridHeaders,
      body: makePdfForm(mixedPdf, "source-b.pdf"),
    });
    expect(resB.status).toBe(202);
    const jobB = await waitCompleted(IngestionJobSchema.parse(await resB.json()).jobId);

    const retrievedA = SourceRetrievalSchema.parse(
      await (await fetch(`${apiOrigin}/api/v1/sources/${jobA.sourceId}`)).json(),
    );
    const retrievedB = SourceRetrievalSchema.parse(
      await (await fetch(`${apiOrigin}/api/v1/sources/${jobB.sourceId}`)).json(),
    );

    expect(retrievedA.accountingSummary?.state).toBe("measured");
    expect(retrievedA.accountingSummary?.committedMicroMyr).toBeGreaterThan(0);
    const assetA = retrievedA.source.ingestion!.visualAssets[0]!;
    const assetB = retrievedB.source.ingestion!.visualAssets[0]!;

    // Valid source-scoped PNG retrieval.
    const pngRes = await fetch(`${apiOrigin}/api/v1/sources/${jobA.sourceId}/assets/${assetA.id}`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");
    expect(pngRes.headers.get("cache-control")).toBe("no-store");
    expect(pngRes.headers.get("x-content-type-options")).toBe("nosniff");
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(pngBytes.byteLength).toBe(assetA.byteLength);
    expect(createHash("sha256").update(pngBytes).digest("hex")).toBe(assetA.sha256);

    // Cross-source asset access rejected with 404!
    expect(
      (await fetch(`${apiOrigin}/api/v1/sources/${jobA.sourceId}/assets/${assetB.id}`)).status,
    ).toBe(404);
    expect(
      (await fetch(`${apiOrigin}/api/v1/sources/${randomUUID()}/assets/${assetA.id}`)).status,
    ).toBe(404);

    // Malformed UUIDs / path traversal rejected with 400!
    expect((await fetch(`${apiOrigin}/api/v1/sources/not-a-uuid/assets/${assetA.id}`)).status).toBe(
      400,
    );
    expect(
      (await fetch(`${apiOrigin}/api/v1/sources/${jobA.sourceId}/assets/..%2F..%2Fetc`)).status,
    ).toBe(400);

    // Tampered file on disk -> safe 500 error without leaking filesystem paths or storage keys.
    const mappingA = asTestOwner(local, () =>
      local.repositories.sources.getVisualAsset(jobA.sourceId, assetA.id),
    )!;
    const visualPathA = path.join(root, ".data", "source-visuals", mappingA.storageKey);
    const corrupted = Buffer.from(pngBytes);
    corrupted[corrupted.byteLength - 1] = corrupted[corrupted.byteLength - 1]! ^ 0xff;
    writeFileSync(visualPathA, corrupted);

    const tamperedRes = await fetch(
      `${apiOrigin}/api/v1/sources/${jobA.sourceId}/assets/${assetA.id}`,
    );
    expect(tamperedRes.status).toBe(500);
    const tamperedText = await tamperedRes.text();
    expect(tamperedText).not.toContain(mappingA.storageKey);
    expect(tamperedText).not.toContain(root);
    expect(ApiErrorResponseSchema.safeParse(JSON.parse(tamperedText)).success).toBe(true);

    // Missing file on disk -> safe 500 error without leaking filesystem paths or storage keys.
    unlinkSync(visualPathA);
    const missingRes = await fetch(
      `${apiOrigin}/api/v1/sources/${jobA.sourceId}/assets/${assetA.id}`,
    );
    expect(missingRes.status).toBe(500);
    const missingText = await missingRes.text();
    expect(missingText).not.toContain(mappingA.storageKey);
    expect(missingText).not.toContain(root);
    expect(ApiErrorResponseSchema.safeParse(JSON.parse(missingText)).success).toBe(true);
  });
});
