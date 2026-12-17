import {
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  SOURCE_INGESTION_SCHEMA_VERSION,
  projectSourceSegmentText,
  type SourceDocument,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IngestionPage } from "../features/ingestion/IngestionPage";

const JOB_ID = "13131313-1313-4131-8131-131313131313";
const SOURCE_ID = "24242424-2424-4242-8242-242424242424";
const SEG_TITLE_ID = "35353535-3535-4353-8353-353535353531";
const SEG_TABLE_ID = "35353535-3535-4353-8353-353535353532";
const UNRESOLVED_ID = "46464646-4646-4464-8464-464646464646";

function makePptxSource(): SourceDocument {
  const tableEvidence: SourceSegmentEvidence = {
    segmentId: SEG_TABLE_ID,
    kind: "table",
    origin: "native",
    provenance: {
      kind: "pptx",
      slideNumber: 2,
      section: "slide",
      granularity: "structural-element",
      shapeId: "6",
      shapeName: "Calibration Table",
      sourcePart: "ppt/slides/slide3.xml",
    },
    table: {
      rowCount: 2,
      columnCount: 2,
      cells: [
        {
          row: 1,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Trial" },
        },
        {
          row: 1,
          column: 2,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "text", text: "Yield (%)" },
        },
        {
          row: 2,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "Phase A" },
        },
        {
          row: 2,
          column: 2,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "84.2" },
        },
      ],
    },
  };

  return {
    id: SOURCE_ID,
    fileName: "lecture-deck.pptx",
    format: "pptx",
    status: "partial",
    segments: [
      {
        id: SEG_TITLE_ID,
        text: "Thermodynamics Overview",
        locator: { kind: "pptx-slide", slideNumber: 1 },
      },
      {
        id: SEG_TABLE_ID,
        text: projectSourceSegmentText(tableEvidence),
        locator: { kind: "pptx-slide", slideNumber: 2 },
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message:
          "Slide 2 (Force Diagram): embedded visual was not recovered during native-only PPTX extraction.",
        locator: { kind: "pptx-slide", slideNumber: 2 },
      },
    ],
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: [
        {
          segmentId: SEG_TITLE_ID,
          kind: "text",
          origin: "native",
          provenance: {
            kind: "pptx",
            slideNumber: 1,
            section: "slide",
            granularity: "region",
            bounds: { x0: 0.05, y0: 0.05, x1: 0.95, y1: 0.15 },
            shapeId: "2",
            shapeName: "Title 1",
            sourcePart: "ppt/slides/slide1.xml",
          },
        },
        tableEvidence,
      ],
      visualAssets: [],
      auxiliaryContent: [],
      unresolvedVisuals: [
        {
          id: UNRESOLVED_ID,
          reasonCode: "VISUAL_PROCESSING_DISABLED",
          explanation:
            "Slide 2 (Force Diagram): embedded visual was not recovered during native-only PPTX extraction.",
          provenance: {
            kind: "pptx",
            slideNumber: 2,
            section: "slide",
            granularity: "region",
            bounds: { x0: 0.05, y0: 0.2, x1: 0.45, y1: 0.6 },
            shapeId: "4",
            shapeName: "Force Diagram",
            sourcePart: "ppt/slides/slide3.xml",
            relationshipId: "rIdDiag",
          },
          warningIndex: 0,
        },
      ],
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PF-04.5-C frontend native PPTX ingestion and slide/shape provenance view", () => {
  it("authorizes Office hybrid upload and displays native structural provenance", async () => {
    const pptxSource = makePptxSource();
    const calls: Array<[string, RequestInit | undefined]> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push([url, init]);
      if (url === "/api/v1/sources/ingestion-capabilities") {
        return Response.json({ defaultMode: "native-only", hybridAvailable: true });
      }
      if (url === "/api/v1/sources/upload") {
        return Response.json({ jobId: JOB_ID, status: "queued" }, { status: 202 });
      }
      if (url === "/api/v1/ingestion-jobs/" + JOB_ID) {
        return Response.json({ jobId: JOB_ID, status: "completed", sourceId: SOURCE_ID });
      }
      if (url === "/api/v1/sources/" + SOURCE_ID) {
        return Response.json({ source: pptxSource });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    render(<IngestionPage />);

    const hybridRadio = await screen.findByRole("radio", { name: /Hybrid extraction/i });
    expect(hybridRadio).toBeEnabled();
    fireEvent.click(hybridRadio);
    expect(hybridRadio).toBeChecked();

    const pptxFile = new File(["PK\x03\x04"], "lecture-deck.pptx", {
      type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    });
    const fileInput = screen.getByLabelText(/Document file/i);
    expect(fileInput).toHaveAttribute("accept", expect.stringContaining(".pptx"));
    fireEvent.change(fileInput, { target: { files: [pptxFile] } });

    expect(hybridRadio).toBeEnabled();
    expect(hybridRadio).toBeChecked();
    expect(screen.getByText(/Office requests include no surrounding native text/i)).toBeVisible();
    const consent = screen.getByRole("checkbox", { name: /I authorize external processing/i });
    expect(consent).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Upload and extract" })).toBeDisabled();
    fireEvent.click(consent);

    // Switching between PDF and Office resets the mode and requires fresh consent.
    const pdf = new File(["%PDF-1.7"], "alternate.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [pdf] } });
    expect(screen.getByRole("radio", { name: /Native-only extraction/i })).toBeChecked();
    fireEvent.change(fileInput, { target: { files: [pptxFile] } });
    fireEvent.click(hybridRadio);
    const replacementConsent = screen.getByRole("checkbox", {
      name: /I authorize external processing/i,
    });
    expect(replacementConsent).not.toBeChecked();
    fireEvent.click(replacementConsent);
    fireEvent.click(screen.getByRole("button", { name: "Upload and extract" }));

    expect(await screen.findByText("lecture-deck.pptx")).toBeVisible();
    fireEvent.click(await screen.findByText("Advanced details"));
    const uploadCall = calls.find(([url]) => url === "/api/v1/sources/upload")!;
    const uploadHeaders = uploadCall[1]?.headers as Headers;
    expect(uploadHeaders.get(INGESTION_EXTRACTION_MODE_HEADER)).toBe("hybrid");
    expect(uploadHeaders.get(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)).toBe(
      INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    );

    // Displays factual Slide 1 & Slide 2 regions with shape provenance badges and zero fabricated Page labels
    expect(
      within(screen.getByRole("region", { name: "Slide 1" })).getByText("Thermodynamics Overview"),
    ).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "Slide 2" })).getByText(
        "Calibration Table · Shape 6 · ppt/slides/slide3.xml",
      ),
    ).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Slide 2" })).getByText("84.2")).toBeVisible();
    expect(screen.queryByRole("region", { name: /^Page \d+/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Unresolved visuals \(1\)/)).toBeVisible();
  });
});
