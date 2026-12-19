import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceDocumentSchema,
  projectSourceSegmentText,
  type SourceDocument,
  type SourceReference,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QuizSourcePicker } from "../features/quiz/QuizSourcePicker";
import * as sourceApi from "../lib/api/sources";

const FIRST_DOCUMENT = "6eef2381-52bd-49cf-9770-22c5966bd001";
const SECOND_DOCUMENT = "6eef2381-52bd-49cf-9770-22c5966bd002";
const NATIVE_SEGMENT = "6eef2381-52bd-49cf-9770-22c5966bd003";
const SECOND_NATIVE_SEGMENT = "6eef2381-52bd-49cf-9770-22c5966bd004";
const AI_SEGMENT = "6eef2381-52bd-49cf-9770-22c5966bd005";
const ASSET_ID = "6eef2381-52bd-49cf-9770-22c5966bd006";
const UNUSABLE_DOCUMENT = "6eef2381-52bd-49cf-9770-22c5966bd007";

const provenance = {
  kind: "pdf",
  pageNumber: 1,
  granularity: "page",
} as const;

const recoveredEvidence: SourceSegmentEvidence = {
  segmentId: AI_SEGMENT,
  kind: "text",
  origin: "ai",
  provenance,
  aiProvenance: {
    provider: "gemini",
    model: "synthetic-test-model",
  },
  visualAssetIds: [ASSET_ID],
  recoveredText: "AI-recovered diagram description.",
};

const nativeDocument = SourceDocumentSchema.parse({
  id: FIRST_DOCUMENT,
  fileName: "biology.pdf",
  format: "pdf",
  status: "ready",
  segments: [
    {
      id: NATIVE_SEGMENT,
      text: "Plants carry out photosynthesis.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
  ],
  warnings: [],
});

const mixedDocument = SourceDocumentSchema.parse({
  id: SECOND_DOCUMENT,
  fileName: "mixed-evidence.pdf",
  format: "pdf",
  status: "partial",
  segments: [
    {
      id: SECOND_NATIVE_SEGMENT,
      text: "Native instructional passage.",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
    {
      id: AI_SEGMENT,
      text: projectSourceSegmentText(recoveredEvidence),
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
  ],
  warnings: [
    {
      code: "UNREADABLE_CONTENT",
      message: "One part of the document was unreadable.",
    },
  ],
  ingestion: {
    version: SOURCE_INGESTION_SCHEMA_VERSION,
    segmentEvidence: [
      {
        segmentId: SECOND_NATIVE_SEGMENT,
        kind: "text",
        origin: "native",
        provenance,
      },
      recoveredEvidence,
    ],
    visualAssets: [
      {
        id: ASSET_ID,
        kind: "rendered-page",
        mimeType: "image/png",
        sha256: "a".repeat(64),
        byteLength: 8,
        widthPx: 2,
        heightPx: 2,
        provenance,
      },
    ],
    auxiliaryContent: [],
    unresolvedVisuals: [],
  },
});

const unusableDocument = SourceDocumentSchema.parse({
  id: UNUSABLE_DOCUMENT,
  fileName: "unreadable.pdf",
  format: "pdf",
  status: "unusable",
  segments: [],
  warnings: [
    {
      code: "NO_USABLE_TEXT",
      message: "No readable text was recovered.",
    },
  ],
});

function sourceSummary(source: SourceDocument) {
  return {
    id: source.id,
    fileName: source.fileName,
    format: source.format,
    status: source.status,
    segmentCount: source.segments.length,
    warningCount: source.warnings.length,
    retainedVisualCount: source.ingestion?.visualAssets.length ?? 0,
    unresolvedVisualCount: source.ingestion?.unresolvedVisuals.length ?? 0,
  };
}

function mockSources() {
  const documents = [nativeDocument, mixedDocument, unusableDocument];

  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === "/api/v1/sources") {
      return Response.json({ sources: documents.map(sourceSummary) });
    }

    const source = documents.find((item) => url === `/api/v1/sources/${item.id}`);

    if (source) {
      return Response.json({ source });
    }

    throw new Error("Unexpected API request");
  });
}

function renderPicker() {
  const onChange = vi.fn();

  function PickerHarness() {
    const [references, setReferences] = useState<readonly SourceReference[]>([]);

    return (
      <QuizSourcePicker
        references={references}
        onChange={(next) => {
          setReferences(next);
          onChange(next);
        }}
      />
    );
  }

  render(<PickerHarness />);

  return onChange;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Module 2 instructional source picker", () => {
  it("selects a native document and preserves selection when opening another source", async () => {
    mockSources();
    const onChange = renderPicker();

    fireEvent.click(await screen.findByRole("button", { name: "Open biology.pdf" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select the whole source" }));

    expect(onChange).toHaveBeenLastCalledWith([{ documentId: FIRST_DOCUMENT }]);

    fireEvent.click(screen.getByRole("button", { name: "Open mixed-evidence.pdf" }));

    expect(await screen.findByText(/Extraction is partial/i)).toBeVisible();

    const summary = within(
      screen.getByRole("region", { name: "Selected instructional references" }),
    );

    expect(summary.getByText("biology.pdf")).toBeVisible();
    expect(summary.getByText("Whole document")).toBeVisible();

    expect(screen.getByRole("checkbox", { name: "Select the whole source" })).toBeDisabled();
  });

  it("ignores a delayed source response after opening and selecting another document", async () => {
    let resolveFirstResponse!: (response: Response) => void;

    const firstResponse = new Promise<Response>((resolve) => {
      resolveFirstResponse = resolve;
    });

    const requestSource = vi.spyOn(sourceApi, "requestSource");

    const fetcher = mockSources().mockImplementation(async (url) => {
      if (url === "/api/v1/sources") {
        return Response.json({
          sources: [nativeDocument, mixedDocument].map(sourceSummary),
        });
      }

      if (url === `/api/v1/sources/${FIRST_DOCUMENT}`) {
        return firstResponse;
      }

      if (url === `/api/v1/sources/${SECOND_DOCUMENT}`) {
        return Response.json({ source: mixedDocument });
      }

      throw new Error("Unexpected API request");
    });

    const onChange = renderPicker();

    fireEvent.click(await screen.findByRole("button", { name: "Open biology.pdf" }));

    expect(screen.getByRole("status")).toHaveTextContent("Loading saved instructional source");

    const firstRequest = requestSource.mock.results[0];

    if (firstRequest?.type !== "return") {
      throw new Error("Expected the first source request to be pending.");
    }

    const firstFetch = fetcher.mock.calls.find(
      ([url]) => url === `/api/v1/sources/${FIRST_DOCUMENT}`,
    );

    expect(firstFetch?.[1]?.signal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Open mixed-evidence.pdf" }));

    expect(firstFetch?.[1]?.signal?.aborted).toBe(true);

    expect(await screen.findByLabelText("Persisted source ID")).toHaveValue(SECOND_DOCUMENT);

    fireEvent.click(screen.getByText("Choose individual segments"));

    fireEvent.click(screen.getByLabelText(/Segment 1.*Native instructional passage/));

    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      {
        documentId: SECOND_DOCUMENT,
        segmentId: SECOND_NATIVE_SEGMENT,
      },
    ]);

    await act(async () => {
      resolveFirstResponse(Response.json({ source: nativeDocument }));
      await Promise.allSettled([firstRequest.value]);
    });

    expect(screen.getByLabelText("Persisted source ID")).toHaveValue(SECOND_DOCUMENT);
    expect(screen.getByRole("heading", { name: "mixed-evidence.pdf" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "biology.pdf" })).not.toBeInTheDocument();

    expect(screen.getByLabelText(/Segment 1.*Native instructional passage/)).toBeChecked();

    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      {
        documentId: SECOND_DOCUMENT,
        segmentId: SECOND_NATIVE_SEGMENT,
      },
    ]);

    const selected = within(
      screen.getByRole("region", { name: "Selected instructional references" }),
    );

    expect(selected.getByText("mixed-evidence.pdf")).toBeVisible();
    expect(selected.queryByText("biology.pdf")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("allows native segments and excludes AI-recovered text", async () => {
    mockSources();
    const onChange = renderPicker();

    fireEvent.click(await screen.findByRole("button", { name: "Open mixed-evidence.pdf" }));

    expect(await screen.findByText("One part of the document was unreadable.")).toBeVisible();

    fireEvent.click(screen.getByText("Choose individual segments"));

    const native = screen.getByLabelText(/Segment 1.*Native instructional passage/);
    const recovered = screen.getByLabelText(/Segment 2/);

    expect(native).toBeEnabled();
    expect(recovered).toBeDisabled();

    fireEvent.click(native);

    expect(onChange).toHaveBeenLastCalledWith([
      { documentId: SECOND_DOCUMENT, segmentId: SECOND_NATIVE_SEGMENT },
    ]);

    const summary = within(
      screen.getByRole("region", { name: "Selected instructional references" }),
    );

    expect(summary.getByText("mixed-evidence.pdf")).toBeVisible();
    expect(summary.getByText(`Segment ${SECOND_NATIVE_SEGMENT}`)).toBeVisible();
  });

  it("removes a selected reference while another source is open", async () => {
    mockSources();
    const onChange = renderPicker();

    fireEvent.click(await screen.findByRole("button", { name: "Open biology.pdf" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select the whole source" }));

    fireEvent.click(screen.getByRole("button", { name: "Open mixed-evidence.pdf" }));
    await screen.findByText(/Extraction is partial/i);

    const summary = within(
      screen.getByRole("region", { name: "Selected instructional references" }),
    );

    fireEvent.click(summary.getByRole("button", { name: "Remove biology.pdf, Whole document" }));

    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(summary.getByText("No instructional sources selected.")).toBeVisible();
  });

  it("prevents selection of an unusable document", async () => {
    mockSources();
    const onChange = renderPicker();

    fireEvent.click(await screen.findByRole("button", { name: "Open unreadable.pdf" }));

    expect(await screen.findByText("No readable text was recovered.")).toBeVisible();
    expect(screen.getByText("No eligible evidence for this selection.")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Select the whole source" })).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("recovers from a failed document request", async () => {
    mockSources().mockImplementation(async (url) => {
      if (url === "/api/v1/sources") {
        return Response.json({ sources: [sourceSummary(nativeDocument)] });
      }

      throw new Error("Offline");
    });

    renderPicker();

    fireEvent.click(await screen.findByRole("button", { name: "Open biology.pdf" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load instructional source",
    );

    vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json({ source: nativeDocument }));

    fireEvent.click(screen.getByRole("button", { name: "Retry source" }));

    expect(await screen.findByRole("checkbox", { name: "Select the whole source" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("uses the shared library's loading, error, retry and empty-library states", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(Response.json({ sources: [] }));

    renderPicker();

    expect(screen.getByRole("status")).toHaveTextContent("Loading source library");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load the source library.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry source library" }));

    expect(await screen.findByText("No saved sources yet.")).toBeVisible();
  });
});
