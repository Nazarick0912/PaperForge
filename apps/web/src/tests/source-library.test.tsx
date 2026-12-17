import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceDocumentSchema,
  type SourceDocument,
  type SourceReference,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SourceInspection } from "../components/sources/HybridEvidenceView";
import { SourceLibrary } from "../components/sources/SourceLibrary";
import { SourceSelection } from "../components/sources/SourceSelection";
import { IngestionPage } from "../features/ingestion/IngestionPage";

const DOC = "11111111-1111-4111-8111-111111111111";
const FIRST = "22222222-2222-4222-8222-222222222222";
const SECOND = "33333333-3333-4333-8333-333333333333";
const ORIGINAL = "44444444-4444-4444-8444-444444444444";
const DERIVED = "55555555-5555-4555-8555-555555555555";

const lesson: SourceDocument = {
  id: DOC,
  fileName: "lesson.docx",
  format: "docx",
  status: "partial",
  segments: [
    {
      id: FIRST,
      text: "Explain voltage.",
      locator: { kind: "docx-paragraph", paragraphNumber: 2 },
    },
    { id: SECOND, text: "Assessment rubric." },
  ],
  warnings: [{ code: "UNREADABLE_CONTENT", message: "One diagram was unreadable." }],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows loading, empty and retryable error states", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(Response.json({ sources: [] }));
  render(<SourceLibrary onOpen={vi.fn()} />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading source library");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load");
  fireEvent.click(screen.getByRole("button", { name: "Retry source library" }));
  expect(await screen.findByText("No saved sources yet.")).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("opens a saved source and keeps exam structure and instructional selection separate", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    switch (url) {
      case "/api/v1/sources":
        return Response.json({
          sources: [
            {
              id: DOC,
              fileName: lesson.fileName,
              format: "docx",
              status: "partial",
              segmentCount: 2,
              warningCount: 1,
              unresolvedVisualCount: 0,
              retainedVisualCount: 0,
            },
          ],
        });
      case "/api/v1/sources/ingestion-capabilities":
        return Response.json({ defaultMode: "native-only", hybridAvailable: false });
      case "/api/v1/sources/" + DOC:
        return Response.json({ source: lesson });
      default:
        throw new Error("Unexpected request");
    }
  });
  render(<IngestionPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open lesson.docx" }));
  fireEvent.click(await screen.findByText("Advanced details"));
  expect(await screen.findByText("One diagram was unreadable.")).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Paragraph 2" })).getByText("Explain voltage."),
  ).toBeVisible();
  expect(screen.getByText("Paragraphs processed")).toBeVisible();

  const purpose = screen.getByRole("combobox", { name: "Selection purpose" });
  fireEvent.change(purpose, { target: { value: "structural" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Select the whole source" }));
  expect(screen.getByText("1 selected references")).toBeVisible();
  fireEvent.change(purpose, { target: { value: "instructional" } });
  expect(screen.getByText("0 selected references")).toBeVisible();
  fireEvent.change(purpose, { target: { value: "structural" } });
  expect(screen.getByRole("checkbox", { name: "Select the whole source" })).toBeChecked();
  expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
});

it("enforces module policy, emits canonical segment IDs, and allows deselection", () => {
  const onChange = vi.fn();
  function ModulePicker() {
    const [references, setReferences] = useState<readonly SourceReference[]>([]);
    return (
      <SourceSelection
        source={lesson}
        purpose="instructional"
        references={references}
        allowsReference={(reference) => reference.segmentId === FIRST}
        onChange={(next) => {
          setReferences(next);
          onChange(next);
        }}
      />
    );
  }
  const { rerender } = render(<ModulePicker />);
  expect(screen.getByRole("checkbox", { name: "Select the whole source" })).toBeDisabled();
  fireEvent.click(screen.getByText("Choose individual segments"));
  const eligible = screen.getByLabelText(/Segment 1.*Explain voltage/);
  expect(screen.getByLabelText(/Segment 2.*Assessment rubric/)).toBeDisabled();
  fireEvent.click(eligible);
  expect(onChange).toHaveBeenLastCalledWith([{ documentId: DOC, segmentId: FIRST }]);
  fireEvent.click(eligible);
  expect(onChange).toHaveBeenLastCalledWith([]);
  rerender(
    <SourceSelection
      source={{ ...lesson, status: "unusable", segments: [] }}
      purpose="structural"
      references={[]}
      onChange={onChange}
    />,
  );
  expect(screen.getByText("No eligible evidence for this selection.")).toBeVisible();
});

it("previews an Office original JPEG and its derived PNG in one occurrence and releases object URLs", async () => {
  const provenance = {
    kind: "pptx",
    section: "slide",
    granularity: "structural-element",
    slideNumber: 3,
    shapeName: "Circuit diagram",
    shapeId: "6",
    sourcePart: "ppt/slides/slide7.xml",
    relationshipId: "rId5",
  } as const;
  const original: SourceVisualAsset = {
    id: ORIGINAL,
    kind: "embedded-original",
    provenance,
    mimeType: "image/jpeg",
    byteLength: 4,
    sha256: "a".repeat(64),
  };
  const derived: SourceVisualAsset = {
    ...original,
    id: DERIVED,
    mimeType: "image/png",
    kind: "derived-image",
    derivedFrom: { assetId: ORIGINAL, transformation: "Decode JPEG and encode PNG" },
  };
  const slides = SourceDocumentSchema.parse({
    id: DOC,
    fileName: "slides.pptx",
    status: "ready",
    format: "pptx",
    segments: [{ id: FIRST, text: "Circuit lesson" }],
    warnings: [],
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: [{ segmentId: FIRST, kind: "text", origin: "native", provenance }],
      visualAssets: [original, derived],
      auxiliaryContent: [],
      unresolvedVisuals: [],
    },
  });
  const createObjectURL = vi.fn((blob: Blob) => "blob:" + blob.type);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    },
  );
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
    async (url) =>
      new Response(Uint8Array.of(0, 1, 2, 3), {
        headers: { "Content-Type": String(url).endsWith(ORIGINAL) ? "image/jpeg" : "image/png" },
      }),
  );
  const { unmount } = render(<SourceInspection source={slides} />);
  const assets = screen.getByRole("region", { name: "Retained visual assets" });
  expect(within(assets).getAllByRole("figure")).toHaveLength(1);
  expect(within(assets).getByText(/Circuit diagram.*Shape 6.*Relationship rId5/)).toBeVisible();
  expect(assets).toHaveTextContent("Slide 3");
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(within(assets).getByRole("button", { name: "Preview original embedded image" }));
  expect(await within(assets).findByRole("img")).toHaveAttribute("src", "blob:image/jpeg");
  fireEvent.click(within(assets).getByRole("button", { name: "Preview derived processing image" }));
  expect(await within(assets).findByRole("img")).toHaveAttribute("src", "blob:image/png");
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:image/jpeg");
  unmount();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:image/png");
});
