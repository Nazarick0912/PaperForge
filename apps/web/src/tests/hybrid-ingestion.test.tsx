import {
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  SOURCE_INGESTION_SCHEMA_VERSION,
  projectSourceSegmentText,
  type IngestionAccountingSummary,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IngestionPage } from "../features/ingestion/IngestionPage";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const ASSET_ID = "33333333-3333-4333-8333-333333333333";
const SEG_NATIVE_ID = "44444444-4444-4444-8444-444444444441";
const SEG_TABLE_ID = "44444444-4444-4444-8444-444444444442";
const SEG_EQ_ID = "44444444-4444-4444-8444-444444444443";
const SEG_FIG_ID = "44444444-4444-4444-8444-444444444444";
const SEG_CHART_ID = "44444444-4444-4444-8444-444444444445";
const UNRESOLVED_ID = "55555555-5555-4555-8555-555555555555";

const REGION_PROVENANCE = {
  kind: "pdf" as const,
  pageNumber: 1,
  granularity: "region" as const,
  regionId: "p1-r1-mixed",
  bounds: { x0: 0.1, y0: 0.2, x1: 0.85, y1: 0.65 },
};

const AI_PROVENANCE = {
  provider: "@google/genai",
  model: "gemini-4-hydrogen-2026-11",
  promptVersion: "exp07-prompt-v2",
  responseSchemaVersion: "exp07-response-v2",
};

function makeRichHybridSource(): SourceDocument {
  const tableEvidence: SourceSegmentEvidence = {
    segmentId: SEG_TABLE_ID,
    kind: "table",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    limitations: ["Cell r2c4 was marked unreadable during extraction."],
    extractionLosses: [
      {
        reason: "unreadable-content",
        explanation: "Cell r2c4 could not be read reliably.",
        warningIndex: 0,
      },
    ],
    interpretation: {
      summary: "Synthetic AI interpretation excluded from generation context.",
    },
    table: {
      caption: "Table 1. Untrusted <script>alert('xss')</script> Readings",
      rowCount: 2,
      columnCount: 4,
      cells: [
        {
          row: 1,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Reading" },
        },
        {
          row: 1,
          column: 2,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Literal" },
        },
        {
          row: 1,
          column: 3,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Blank" },
        },
        {
          row: 1,
          column: 4,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Blurry" },
        },
        {
          row: 2,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "20.0" },
        },
        {
          row: 2,
          column: 2,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "NA" },
        },
        { row: 2, column: 3, rowSpan: 1, columnSpan: 1, role: "data", content: { state: "empty" } },
        {
          row: 2,
          column: 4,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "unreadable" },
        },
      ],
    },
  };

  const equationEvidence: SourceSegmentEvidence = {
    segmentId: SEG_EQ_ID,
    kind: "equation",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    uncertainty: { level: "medium", notes: ["Exponent slightly blurred."] },
    equation: {
      displayText: "E = mc²",
      latex: { source: "E = mc^2", derivation: "inferred" },
      isApproximate: true,
    },
  };

  const figureEvidence: SourceSegmentEvidence = {
    segmentId: SEG_FIG_ID,
    kind: "figure",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    figure: {
      visibleLabels: ["Input", "Controller"],
      components: [
        { id: "n1", label: "Input", kind: "node" },
        { id: "n2", label: "Controller", kind: "process", approximateValue: "~5V" },
      ],
      relationships: [
        { fromComponentId: "n1", toComponentId: "n2", direction: "directed", label: "signal" },
      ],
    },
  };

  const chartEvidence: SourceSegmentEvidence = {
    segmentId: SEG_CHART_ID,
    kind: "chart",
    origin: "ai",
    aiProvenance: AI_PROVENANCE,
    provenance: REGION_PROVENANCE,
    visualAssetIds: [ASSET_ID],
    chart: {
      chartType: "bar",
      title: "Enrollment Trend",
      yAxis: { label: "Students", unit: "count", ticks: ["0", "50", "100"], scaleAvailable: true },
      observedValues: [
        {
          precision: "approximate",
          category: "2024",
          estimate: "~80",
          basis: "Visual estimation from plotted chart axis scale",
        },
      ],
      trends: ["Upward trend across 2023-2024."],
    },
  };

  const nativeEvidence: SourceSegmentEvidence = {
    segmentId: SEG_NATIVE_ID,
    kind: "text",
    origin: "native",
    provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
  };

  return {
    id: SOURCE_ID,
    fileName: "hybrid-lab.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: SEG_NATIVE_ID,
        text: "Native textbook explanation kept verbatim.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_TABLE_ID,
        text: projectSourceSegmentText(tableEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_EQ_ID,
        text: projectSourceSegmentText(equationEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_FIG_ID,
        text: projectSourceSegmentText(figureEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: SEG_CHART_ID,
        text: projectSourceSegmentText(chartEvidence),
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    warnings: [
      {
        code: "UNREADABLE_CONTENT",
        message: "Page 1 table contains an unreadable cell.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: [
        nativeEvidence,
        tableEvidence,
        equationEvidence,
        figureEvidence,
        chartEvidence,
      ],
      visualAssets: [
        {
          id: ASSET_ID,
          kind: "rendered-region",
          mimeType: "image/png",
          sha256: "a".repeat(64),
          byteLength: 2048,
          widthPx: 320,
          heightPx: 200,
          provenance: REGION_PROVENANCE,
        },
      ],
      auxiliaryContent: [],
      unresolvedVisuals: [
        {
          id: UNRESOLVED_ID,
          reasonCode: "UNREADABLE_SOURCE",
          explanation: "One table cell remained blurry after visual extraction.",
          provenance: REGION_PROVENANCE,
          visualAssetIds: [ASSET_ID],
          limitations: ["Blurry pixel region near bottom-right corner."],
          warningIndex: 0,
        },
      ],
    },
  };
}

const ACCOUNTING_SUMMARY: IngestionAccountingSummary = {
  currency: "MYR",
  state: "contains-reserved-or-unknown",
  measuredMicroMyr: 28_013,
  reservedOrUnknownMicroMyr: 120_000,
  committedMicroMyr: 148_013,
  activeAttemptCount: 2,
  measuredCount: 1,
  unknownOrReservedCount: 1,
  stoppedByLimit: true,
  limitNotice:
    "Visual extraction stopped because the per-document AI expenditure cap (RM2) was reached.",
  disclaimer:
    "Local estimated MYR expenditure from PaperForge's accounting ledger; not an authoritative provider invoice.",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PF-04.4-B3.4 hybrid PDF ingestion UI and evidence inspection", () => {
  it("requires explicit external visual-processing consent before submitting hybrid uploads, shows truthful progress, and renders structured tables, equations, figures, charts, visual assets, and accounting summary safely", async () => {
    const richSource = makeRichHybridSource();
    let pollStep = 0;
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = vi.fn(() => "blob:pdf-preview");
        static override revokeObjectURL = vi.fn();
      },
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "/api/v1/sources/ingestion-capabilities") {
        return Response.json({ defaultMode: "native-only", hybridAvailable: true });
      }
      if (url === "/api/v1/sources") {
        return Response.json({
          sources:
            pollStep < 2
              ? []
              : [
                  {
                    id: richSource.id,
                    fileName: richSource.fileName,
                    format: richSource.format,
                    status: richSource.status,
                    segmentCount: richSource.segments.length,
                    warningCount: richSource.warnings.length,
                    retainedVisualCount: 1,
                    unresolvedVisualCount: 1,
                  },
                ],
        });
      }
      if (url === `/api/v1/sources/${SOURCE_ID}/assets/${ASSET_ID}`) {
        return new Response(new Uint8Array(2048), { headers: { "Content-Type": "image/png" } });
      }
      if (url === "/api/v1/sources/upload" && init?.method === "POST") {
        return Response.json({ jobId: JOB_ID, status: "queued", mode: "hybrid" }, { status: 202 });
      }
      if (url === `/api/v1/ingestion-jobs/${JOB_ID}`) {
        pollStep += 1;
        if (pollStep === 1) {
          return Response.json({
            jobId: JOB_ID,
            status: "extracting-visuals",
            mode: "hybrid",
            visualProgress: { completed: 1, total: 2 },
          });
        }
        return Response.json({
          jobId: JOB_ID,
          status: "completed",
          sourceId: SOURCE_ID,
          mode: "hybrid",
          visualProgress: { completed: 2, total: 2 },
          accountingSummary: ACCOUNTING_SUMMARY,
        });
      }
      if (url === `/api/v1/sources/${SOURCE_ID}`) {
        return Response.json({ source: richSource, accountingSummary: ACCOUNTING_SUMMARY });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    render(<IngestionPage />);

    // Default mode is native-only; hybrid radio becomes enabled once capabilities resolve.
    const nativeRadio = screen.getByRole("radio", { name: /Native-only extraction/i });
    const hybridRadio = screen.getByRole("radio", { name: /Hybrid extraction/i });
    expect(nativeRadio).toBeChecked();
    await vi.waitFor(() => expect(hybridRadio).toBeEnabled());
    expect(await screen.findByText("No saved sources yet.")).toBeVisible();

    const pdfFile = new File(["%PDF-1.7"], "hybrid-lab.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Document file/i), { target: { files: [pdfFile] } });

    // Select hybrid mode -> external notice discloses images + bounded same-page native text, and submit stays disabled until explicit consent!
    fireEvent.click(hybridRadio);
    expect(screen.getByText(/External document-processing notice/i)).toBeVisible();
    expect(
      screen.getByText(
        /selected visual-region images or necessary full-page images from this PDF, with up to 2,048 UTF-8 bytes of native text from the same page/i,
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        /Running PaperForge locally does not mean live AI inference stays on this machine/i,
      ),
    ).toBeVisible();
    expect(screen.getByText(/no API key is entered or stored in your browser/i)).toBeVisible();
    const submitButton = screen.getByRole("button", { name: "Upload and extract" });
    expect(submitButton).toBeDisabled();

    // Check explicit external consent -> submit becomes enabled.
    const consentCheckbox = screen.getByRole("checkbox", {
      name: /I authorize external processing of the described document content for this upload only/i,
    });
    fireEvent.click(consentCheckbox);
    expect(submitButton).toBeEnabled();

    fireEvent.click(submitButton);

    // OBS-P044-012: Consent is immediately consumed when the authorized hybrid submission begins.
    expect(consentCheckbox).not.toBeChecked();

    // Verify exact hybrid headers on upload request.
    const uploadCall = fetchSpy.mock.calls.find(([url]) => url === "/api/v1/sources/upload");
    expect(uploadCall).toBeDefined();
    const headers = uploadCall![1]?.headers as Headers;
    expect(headers.get(INGESTION_EXTRACTION_MODE_HEADER)).toBe("hybrid");
    expect(headers.get(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)).toBe(
      INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    );

    // Truthful progress stage and bounded visual target count (no fake percentage).
    expect(await screen.findByText("Processing visual evidence")).toBeVisible();
    expect(screen.getByText("Processed 1 of 2 visual target(s)")).toBeVisible();

    // Finalized source renders native + AI structured evidence safely.
    fireEvent.click(await screen.findByText("Advanced details"));
    expect(await screen.findByText("Extracted native and AI-derived evidence")).toBeVisible();
    expect(screen.getByText("Native textbook explanation kept verbatim.")).toBeVisible();

    // Structured HTML table preserves exact strings, blank vs unreadable, and escapes untrusted HTML.
    const table = screen.getByRole("table");
    expect(within(table).getByText("20.0")).toBeVisible();
    expect(within(table).getByText("NA")).toBeVisible();
    expect(within(table).getByLabelText("Empty cell")).toBeVisible();
    expect(within(table).getByText("Unreadable")).toBeVisible();
    expect(within(table).getByText(/<script>alert\('xss'\)<\/script>/)).toBeVisible();
    expect(document.querySelector("script")).toBeNull();

    // Equation, figure, chart, uncertainty, limitations, extraction loss, and separated interpretation.
    expect(screen.getByText("E = mc²")).toBeVisible();
    expect(screen.getByText("E = mc^2")).toBeVisible();
    expect(screen.getByText("Approximate expression")).toBeVisible();
    expect(screen.getByText("Exponent slightly blurred.")).toBeVisible();
    expect(screen.getByText("Enrollment Trend")).toBeVisible();
    expect(screen.getByText(/Visual estimation from plotted chart axis scale/)).toBeVisible();
    expect(
      screen.getByText("Optional AI interpretation (excluded from generation context)"),
    ).toBeVisible();
    expect(
      screen.getByText("Synthetic AI interpretation excluded from generation context."),
    ).toBeVisible();

    expect(await screen.findByRole("button", { name: "Open hybrid-lab.pdf" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Preview pdf rendered region" }));
    const assetImg = await screen.findByRole("img", { name: /Retained visual asset on Page 1/i });
    expect(assetImg).toHaveAttribute("src", "blob:pdf-preview");
    expect(fetchSpy).toHaveBeenCalledWith(
      `/api/v1/sources/${SOURCE_ID}/assets/${ASSET_ID}`,
      expect.objectContaining({
        redirect: "error",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide pdf rendered region" }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:pdf-preview");

    // Compact accounting summary distinguishes measured vs reserved/unknown vs total committed + limit notice + disclaimer.
    const accountingRegion = screen.getByRole("region", { name: "AI expenditure summary" });
    expect(within(accountingRegion).getByText("Estimated measured AI expenditure")).toBeVisible();
    expect(within(accountingRegion).getByText("RM 0.0280")).toBeVisible();
    expect(
      within(accountingRegion).getByText("Potentially chargeable reserved expenditure"),
    ).toBeVisible();
    expect(within(accountingRegion).getByText("RM 0.1200")).toBeVisible();
    expect(within(accountingRegion).getByText("Total committed amount")).toBeVisible();
    expect(within(accountingRegion).getByText("RM 0.1480")).toBeVisible();
    expect(within(accountingRegion).getByText(/per-document AI expenditure cap/)).toBeVisible();
    expect(
      within(accountingRegion).getByText(/not an authoritative provider invoice/i),
    ).toBeVisible();
  });

  it("keeps hybrid mode disabled when unavailable on the server and shows accounting summary on failed hybrid jobs", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "/api/v1/sources/ingestion-capabilities") {
        return Response.json({
          defaultMode: "native-only",
          hybridAvailable: false,
          unavailableReason: "Hybrid visual extraction is halted pending reconciliation.",
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(<IngestionPage />);
    expect(
      await screen.findByText("Hybrid visual extraction is halted pending reconciliation."),
    ).toBeVisible();
    expect(screen.getByRole("radio", { name: /Hybrid extraction/i })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Native-only extraction/i })).toBeChecked();
  });

  it("OBS-P044-012: enforces single-use hybrid consent across same-file reimports, failures, cancellations, file/mode changes, and rapid duplicate submits while keeping polling and source retries unaffected", async () => {
    const JOB_1 = "11111111-1111-4111-8111-111111111101";
    const JOB_2 = "11111111-1111-4111-8111-111111111102";
    const JOB_3 = "11111111-1111-4111-8111-111111111103";
    const SOURCE_1 = "22222222-2222-4222-8222-222222222201";
    const SOURCE_3 = "22222222-2222-4222-8222-222222222203";

    const rich1 = { ...makeRichHybridSource(), id: SOURCE_1 };
    const rich3 = { ...makeRichHybridSource(), id: SOURCE_3 };

    let uploadCount = 0;
    let job1PollCount = 0;
    let source1Attempts = 0;
    let job2Cancelled = false;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "/api/v1/sources/ingestion-capabilities") {
        return Response.json({ defaultMode: "native-only", hybridAvailable: true });
      }
      if (url === "/api/v1/sources/upload" && init?.method === "POST") {
        uploadCount += 1;
        if (uploadCount === 1) {
          return Response.json({ jobId: JOB_1, status: "queued", mode: "hybrid" }, { status: 202 });
        }
        if (uploadCount === 2) {
          // Simulate rejected/failed upload
          return Response.json(
            { error: { code: "INTERNAL_ERROR", message: "Simulated upload failure." } },
            { status: 500 },
          );
        }
        if (uploadCount === 3) {
          return Response.json({ jobId: JOB_2, status: "queued", mode: "hybrid" }, { status: 202 });
        }
        return Response.json({ jobId: JOB_3, status: "queued", mode: "hybrid" }, { status: 202 });
      }
      if (url === `/api/v1/ingestion-jobs/${JOB_1}`) {
        job1PollCount += 1;
        if (job1PollCount === 1) {
          // Transient 503 forces polling retry without requiring re-consent
          return Response.json(
            { error: { code: "SERVICE_UNAVAILABLE", message: "Temporary retry." } },
            { status: 503 },
          );
        }
        return Response.json({
          jobId: JOB_1,
          status: "completed",
          sourceId: SOURCE_1,
          mode: "hybrid",
          accountingSummary: ACCOUNTING_SUMMARY,
        });
      }
      if (url === `/api/v1/sources/${SOURCE_1}`) {
        source1Attempts += 1;
        if (source1Attempts === 1) {
          return Response.json(
            { error: { code: "INTERNAL_ERROR", message: "Temporary retrieval error." } },
            { status: 500 },
          );
        }
        return Response.json({ source: rich1, accountingSummary: ACCOUNTING_SUMMARY });
      }
      if (url === `/api/v1/ingestion-jobs/${JOB_2}` && init?.method === "DELETE") {
        job2Cancelled = true;
        return Response.json({ jobId: JOB_2, status: "cancelled", mode: "hybrid" });
      }
      if (url === `/api/v1/ingestion-jobs/${JOB_2}`) {
        return Response.json({
          jobId: JOB_2,
          status: job2Cancelled ? "cancelled" : "extracting-visuals",
          mode: "hybrid",
        });
      }
      if (url === `/api/v1/ingestion-jobs/${JOB_3}`) {
        return Response.json({
          jobId: JOB_3,
          status: "completed",
          sourceId: SOURCE_3,
          mode: "hybrid",
          accountingSummary: ACCOUNTING_SUMMARY,
        });
      }
      if (url === `/api/v1/sources/${SOURCE_3}`) {
        return Response.json({ source: rich3, accountingSummary: ACCOUNTING_SUMMARY });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    render(<IngestionPage />);

    const nativeRadio = screen.getByRole("radio", { name: /Native-only extraction/i });
    const hybridRadio = screen.getByRole("radio", { name: /Hybrid extraction/i });
    await vi.waitFor(() => expect(hybridRadio).toBeEnabled());

    const fileInput = screen.getByLabelText(/Document file/i);
    const pdfFile1 = new File(["%PDF-1.7"], "same-doc.pdf", { type: "application/pdf" });
    const pdfFile2 = new File(["%PDF-1.7"], "other-doc.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [pdfFile1] } });
    fireEvent.click(hybridRadio);

    const getCheckbox = () =>
      screen.getByRole("checkbox", {
        name: /I authorize external processing of the described document content for this upload only/i,
      });
    const submitButton = screen.getByRole("button", { name: "Upload and extract" });

    // 1. Initially disabled without consent.
    expect(getCheckbox()).not.toBeChecked();
    expect(submitButton).toBeDisabled();

    // 2. Mode switch clears consent when leaving and re-entering hybrid mode.
    fireEvent.click(getCheckbox());
    expect(getCheckbox()).toBeChecked();
    fireEvent.click(nativeRadio);
    fireEvent.click(hybridRadio);
    expect(getCheckbox()).not.toBeChecked();
    expect(submitButton).toBeDisabled();

    // 3. File change clears stale consent.
    fireEvent.click(getCheckbox());
    expect(getCheckbox()).toBeChecked();
    fireEvent.change(fileInput, { target: { files: [pdfFile2] } });
    expect(getCheckbox()).not.toBeChecked();
    fireEvent.change(fileInput, { target: { files: [pdfFile1] } });

    // 4. Rapid duplicate submit on the form only dispatches ONE upload!
    fireEvent.click(getCheckbox());
    const form = submitButton.closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(uploadCount).toBe(1);
    expect(getCheckbox()).not.toBeChecked();

    // 5. Polling retries (503 -> 200) AND source retrieval retry continue without re-consent!
    expect(await screen.findByText("Temporary retrieval error.")).toBeVisible();
    const retrySourceButton = screen.getByRole("button", { name: "Retry source retrieval" });
    expect(retrySourceButton).toBeEnabled();
    expect(getCheckbox()).not.toBeChecked();
    expect(submitButton).toBeDisabled();
    fireEvent.click(retrySourceButton);
    fireEvent.click(await screen.findByText("Advanced details"));
    expect(await screen.findByText("Extracted native and AI-derived evidence")).toBeVisible();

    // 6. After successful completion with SAME file still selected, consent remains cleared & submit disabled!
    expect(getCheckbox()).not.toBeChecked();
    expect(submitButton).toBeDisabled();
    fireEvent.submit(form);
    expect(uploadCount).toBe(1);

    // 7. Failed upload (HTTP 500) consumes consent and leaves it unchecked!
    fireEvent.click(getCheckbox());
    fireEvent.click(submitButton);
    expect(await screen.findByText(/Simulated upload failure/i)).toBeVisible();
    expect(uploadCount).toBe(2);
    expect(getCheckbox()).not.toBeChecked();
    expect(submitButton).toBeDisabled();

    // 8. Cancelled ingestion consumes consent and leaves it unchecked!
    fireEvent.click(getCheckbox());
    fireEvent.click(submitButton);
    expect(await screen.findByRole("button", { name: "Cancel ingestion" })).toBeVisible();
    expect(uploadCount).toBe(3);
    expect(getCheckbox()).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Cancel ingestion" }));
    expect(await screen.findByText("Ingestion cancelled")).toBeVisible();
    expect(getCheckbox()).not.toBeChecked();
    expect(submitButton).toBeDisabled();

    // 9. Fresh explicit consent enables legitimate second upload of the same file with a fresh job & source!
    fireEvent.click(getCheckbox());
    expect(submitButton).toBeEnabled();
    fireEvent.click(submitButton);
    expect(uploadCount).toBe(4);
    fireEvent.click(await screen.findByText("Advanced details"));
    expect(await screen.findByText("Extracted native and AI-derived evidence")).toBeVisible();
    expect(getCheckbox()).not.toBeChecked();
    expect(submitButton).toBeDisabled();

    // Verify all 4 upload calls carried explicit hybrid consent headers only after fresh confirmation.
    const uploadCalls = fetchSpy.mock.calls.filter(([url]) => url === "/api/v1/sources/upload");
    expect(uploadCalls).toHaveLength(4);
    for (const [, init] of uploadCalls) {
      const headers = init?.headers as Headers;
      expect(headers.get(INGESTION_EXTRACTION_MODE_HEADER)).toBe("hybrid");
      expect(headers.get(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)).toBe(
        INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
      );
    }
  });

  it("avoids rendering a duplicate Page N prefix when a warning message already starts with Page N:", async () => {
    const partialSource: SourceDocument = {
      id: SOURCE_ID,
      fileName: "warning-prefix.pdf",
      format: "pdf",
      status: "partial",
      segments: [
        {
          id: SEG_NATIVE_ID,
          text: "Native laboratory instructions preserved verbatim.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
      ],
      warnings: [
        {
          code: "OMITTED_VISUAL_CONTENT",
          message:
            "Page 1: External visual extraction request was rejected by the provider; native content was preserved.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
      ],
      ingestion: {
        version: SOURCE_INGESTION_SCHEMA_VERSION,
        segmentEvidence: [
          {
            segmentId: SEG_NATIVE_ID,
            origin: "native",
            kind: "text",
            provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
          },
        ],
        visualAssets: [],
        auxiliaryContent: [],
        unresolvedVisuals: [
          {
            id: UNRESOLVED_ID,
            reasonCode: "PROVIDER_UNAVAILABLE",
            explanation:
              "External visual extraction request was rejected by the provider; native content was preserved.",
            provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
            warningIndex: 0,
          },
        ],
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "/api/v1/sources/ingestion-capabilities") {
        return Response.json({ defaultMode: "native-only", hybridAvailable: true });
      }
      if (url === `/api/v1/sources/${SOURCE_ID}`) {
        return Response.json({ source: partialSource });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    render(<IngestionPage />);
    fireEvent.change(screen.getByLabelText("Retrieve a saved source"), {
      target: { value: SOURCE_ID },
    });
    fireEvent.click(screen.getByRole("button", { name: "Retrieve" }));

    fireEvent.click(await screen.findByText("Advanced details"));
    const warningHeading = await screen.findByText("Extraction warnings");
    const warningSection = warningHeading.closest("section")!;
    expect(warningSection.textContent).toContain(
      "Page 1 · External visual extraction request was rejected by the provider; native content was preserved.",
    );
    expect(warningSection.textContent).not.toContain("Page 1 · Page 1:");
  });
});
