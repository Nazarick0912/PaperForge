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

const JOB_ID = "12121212-1212-4121-8121-121212121212";
const SOURCE_ID = "23232323-2323-4232-8232-232323232323";
const SEG_PARA_ID = "34343434-3434-4343-8343-343434343431";
const SEG_TABLE_ID = "34343434-3434-4343-8343-343434343432";
const UNRESOLVED_ID = "45454545-4545-4454-8454-454545454545";

function makeDocxSource(): SourceDocument {
  const tableEvidence: SourceSegmentEvidence = {
    segmentId: SEG_TABLE_ID,
    kind: "table",
    origin: "native",
    provenance: {
      kind: "docx",
      granularity: "structural-element",
      section: "body",
      elementId: "docx:body/tbl[1]",
      structuralOrder: 2,
      sourcePart: "word/document.xml",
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
          content: { state: "text", text: "Temp (°C)" },
        },
        {
          row: 2,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "T1" },
        },
        {
          row: 2,
          column: 2,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "text", text: "20.0" },
        },
      ],
    },
  };

  return {
    id: SOURCE_ID,
    fileName: "lab-sheet.docx",
    format: "docx",
    status: "partial",
    segments: [
      {
        id: SEG_PARA_ID,
        text: "Answer all questions using the calibration table below.",
        locator: { kind: "docx-paragraph", paragraphNumber: 1 },
      },
      {
        id: SEG_TABLE_ID,
        text: projectSourceSegmentText(tableEvidence),
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message: "Embedded visual diagram was not recovered during native-only DOCX extraction.",
        locator: { kind: "docx-paragraph", paragraphNumber: 2 },
      },
    ],
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: [
        {
          segmentId: SEG_PARA_ID,
          kind: "text",
          origin: "native",
          provenance: {
            kind: "docx",
            granularity: "structural-element",
            section: "body",
            elementId: "docx:body/p[1]",
            paragraphNumber: 1,
            structuralOrder: 1,
            sourcePart: "word/document.xml",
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
            "Embedded visual diagram was not recovered during native-only DOCX extraction.",
          provenance: {
            kind: "docx",
            granularity: "structural-element",
            section: "body",
            elementId: "docx:body/p[2]/img[1]",
            paragraphNumber: 2,
            structuralOrder: 3,
            sourcePart: "word/document.xml",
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

describe("PF-04.5-B frontend native DOCX ingestion and structural provenance view", () => {
  it("authorizes Office hybrid upload and displays native structural provenance", async () => {
    const docxSource = makeDocxSource();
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
        return Response.json({ source: docxSource });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    render(<IngestionPage />);

    const hybridRadio = await screen.findByRole("radio", { name: /Hybrid extraction/i });
    expect(hybridRadio).toBeEnabled();
    fireEvent.click(hybridRadio);
    expect(hybridRadio).toBeChecked();

    const docxFile = new File(["PK\x03\x04"], "lab-sheet.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const fileInput = screen.getByLabelText(/Document file/i);
    expect(fileInput).toHaveAttribute("accept", expect.stringContaining(".docx"));
    fireEvent.change(fileInput, { target: { files: [docxFile] } });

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
    fireEvent.change(fileInput, { target: { files: [docxFile] } });
    fireEvent.click(hybridRadio);
    const replacementConsent = screen.getByRole("checkbox", {
      name: /I authorize external processing/i,
    });
    expect(replacementConsent).not.toBeChecked();
    fireEvent.click(replacementConsent);
    fireEvent.click(screen.getByRole("button", { name: "Upload and extract" }));

    expect(await screen.findByText("lab-sheet.docx")).toBeVisible();
    fireEvent.click(await screen.findByText("Advanced details"));
    const uploadCall = calls.find(([url]) => url === "/api/v1/sources/upload")!;
    const uploadHeaders = uploadCall[1]?.headers as Headers;
    expect(uploadHeaders.get(INGESTION_EXTRACTION_MODE_HEADER)).toBe("hybrid");
    expect(uploadHeaders.get(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)).toBe(
      INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    );

    // Displays factual DOCX structural locations (Paragraph 1, Body (docx:body/tbl[1])) and zero fabricated Page labels
    expect(
      within(screen.getByRole("region", { name: "Paragraph 1" })).getByText(
        "Answer all questions using the calibration table below.",
      ),
    ).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "Body (docx:body/tbl[1])" })).getByText("20.0"),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: /^Page \d+/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Unresolved visuals \(1\)/)).toBeVisible();
  });
});
