import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceDocumentSchema,
  type SourceDocument,
  type SourceReference,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceInspection } from "../components/sources/HybridEvidenceView";
import { SourceLibrary } from "../components/sources/SourceLibrary";
import { SourceSelection } from "../components/sources/SourceSelection";
import { IngestionPage } from "../features/ingestion/IngestionPage";
import { SlidesPage } from "../features/slides/SlidesPage";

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

describe("uploaded PDF deletion", () => {
  beforeEach(() => {
    // jsdom does not implement the native modal methods.
    if (!HTMLDialogElement.prototype.showModal) {
      Object.assign(HTMLDialogElement.prototype, {
        showModal(this: HTMLDialogElement) {
          this.open = true;
        },
        close(this: HTMLDialogElement) {
          this.open = false;
          this.dispatchEvent(new Event("close"));
        },
      });
      return () => {
        Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
        Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
      };
    }
  });

  const item = {
    id: DOC,
    fileName: "lesson.pdf",
    format: "pdf",
    status: "ready",
    segmentCount: 1,
    warningCount: 0,
    retainedVisualCount: 0,
    unresolvedVisualCount: 0,
  };
  const pdf = {
    id: DOC,
    fileName: item.fileName,
    format: item.format,
    status: item.status,
    warnings: [],
    segments: [
      {
        id: FIRST,
        text: "Voltage is measured in volts.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
    ],
  };

  it.each(["ingestion", "slides"])(
    "confirms by ID, allows cancellation and clears the open PDF on %s",
    async (page) => {
      const removals: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        if (url === "/api/v1/sources/ingestion-capabilities")
          return Response.json({ defaultMode: "native-only", hybridAvailable: false });
        if (url === "/api/v1/sources")
          return Response.json({
            sources: [item, { ...item, id: SECOND }].filter(
              (source) => !removals.includes(source.id),
            ),
          });
        if (url === "/api/v1/sources/" + DOC) {
          if (init?.method === "DELETE") {
            expect(new Headers(init.headers).get("X-PaperForge-Intent")).toBe("ingestion");
            expect(init.redirect).toBe("error");
            removals.push(DOC);
            return new Response(null, { status: 204 });
          }
          return Response.json({ source: pdf });
        }
        throw new Error("Unexpected request");
      });
      if (page === "ingestion") render(<IngestionPage />);
      else
        render(
          <MemoryRouter initialEntries={["/slides?mode=mock"]}>
            <SlidesPage />
          </MemoryRouter>,
        );
      fireEvent.click((await screen.findAllByRole("button", { name: "Open lesson.pdf" }))[0]!);
      const selected = await screen.findByRole("checkbox", { name: "Select the whole source" });
      if (page === "ingestion") fireEvent.click(selected);
      expect(selected).toBeChecked();
      const remove = screen.getByRole("button", { name: "Delete lesson.pdf (11111111)" });
      fireEvent.click(remove);
      const dialog = screen.getByRole("dialog", { name: "Delete this PDF?" });
      expect(dialog).toHaveTextContent("Your original file stays on your computer");
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(removals).toEqual([]);
      expect(selected).toBeChecked();
      fireEvent.click(remove);
      fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
      expect(await screen.findByText(/Deleted lesson.pdf/)).toBeVisible();
      expect(removals).toEqual([DOC]);
      expect(screen.queryByRole("checkbox", { name: "Select the whole source" })).toBeNull();
      expect(
        await screen.findByRole("button", { name: "Delete lesson.pdf (33333333)" }),
      ).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Delete lesson.pdf (11111111)" })).toBeNull();
      if (page === "ingestion") {
        expect(screen.getByText("0 selected references")).toBeVisible();
        expect(screen.queryByRole("link", { name: "Draft slides from this PDF" })).toBeNull();
      }
    },
  );

  it("keeps protected sources available and explains blocked deletion", async () => {
    const onDeleted = vi.fn();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          sources: [item, { ...item, id: SECOND, format: "docx", fileName: "lecture.docx" }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "HTTP_ERROR", message: "Saved slides still use this PDF." } },
          { status: 409 },
        ),
      );
    render(<SourceLibrary onOpen={vi.fn()} onDeleted={onDeleted} />);
    fireEvent.click(await screen.findByRole("button", { name: /Delete lesson.pdf/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Saved slides still use this PDF.");
    expect(onDeleted).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Open lesson.pdf" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Delete lecture.docx/ })).toBeNull();
  });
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
