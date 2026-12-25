import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  projectSourceSegmentText,
  type SourceDocument,
  type SourceReference,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { reload, setWorkspaceUser } from "../../lib/workspace";
import { makeRichHybridSource } from "../../features/sources/evidence.fixture";
import { Citation } from "./Citation";

const documentId = crypto.randomUUID();
const lines: [string, number][] = [
  ["Rivers carry sediment towards the coast and slow down", 4],
  ["when the channel widens near the sea.", 4],
  ["Uncited line.", 4],
  ["Deltas form where sediment settles.", 4],
  ["A".repeat(600), 5],
];
const segments = lines.map(([text, pageNumber]) => ({
  id: crypto.randomUUID(),
  text,
  locator: { kind: "pdf-page" as const, pageNumber },
}));
let source: SourceDocument;
let status: number;

beforeEach(() => {
  setWorkspaceUser(crypto.randomUUID());
  status = 200;
  source = {
    id: documentId,
    fileName: "Rivers.pdf",
    format: "pdf",
    status: "ready",
    warnings: [],
    segments,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url) => {
      if (url === "/api/v1/courses") return Response.json({ courses: [] });
      if (url === "/api/v1/assessments") return Response.json([]);
      if (url === "/api/v1/slides") return Response.json({ decks: [] });
      if (url === "/api/v1/sources")
        return Response.json({
          sources:
            status === 200
              ? [
                  {
                    id: documentId,
                    fileName: "Rivers.pdf",
                    format: "pdf",
                    status: "ready",
                    segmentCount: 5,
                    warningCount: 0,
                    retainedVisualCount: 0,
                    unresolvedVisualCount: 0,
                  },
                ]
              : [],
        });
      return status === 200
        ? Response.json({ source })
        : Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function openSources(references: SourceReference[]) {
  await reload();
  render(
    <MemoryRouter>
      <Citation references={references} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Sources (1)" }));
  const dialog = within(screen.getByRole("dialog", { name: "Sources" }));
  await dialog.findByText(status === 200 ? "Rivers.pdf" : "Source");
  return dialog;
}
const cite = (...indexes: number[]) =>
  indexes.map((index) => ({ documentId, segmentId: segments[index]!.id }));

it("shows the cited text by page, marks skipped text and links to the first cited page", async () => {
  const sources = await openSources(cite(4, 0, 1, 3));
  expect(sources.getByText("Page 4")).toBeVisible();
  expect(
    sources.getByText(
      "Rivers carry sediment towards the coast and slow down when the channel widens near the sea.",
    ),
  ).toBeVisible();
  expect(sources.getByText("…")).toBeVisible();
  expect(sources.getByText("Deltas form where sediment settles.")).toBeVisible();
  expect(sources.queryByText(/Uncited line/)).toBeNull();
  expect(sources.getByText("Page 5")).toBeVisible();
  expect(sources.getByRole("link", { name: "Open in Source Library" })).toHaveAttribute(
    "href",
    `/sources?open=${documentId}&page=4`,
  );
});

it("keeps the focused toggle before the expanded, keyboard-focusable passage", async () => {
  const sources = await openSources(cite(4));
  const toggle = sources.getByRole("button", { name: "Show full passage" });
  const passage = sources.getByText(lines[4]![0]).parentElement!.parentElement!;
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(passage.tabIndex).toBe(-1);
  toggle.focus();
  fireEvent.click(toggle);
  expect(sources.getByRole("button", { name: "Show less" })).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveAttribute("aria-controls", passage.id);
  expect(toggle.compareDocumentPosition(passage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(passage.tabIndex).toBe(0);
  fireEvent.click(toggle);
  expect(toggle).toHaveFocus();
  expect(passage.tabIndex).toBe(-1);
});

it("offers one full passage toggle before the first block of a passage", async () => {
  source = {
    ...source,
    segments: [
      { ...segments[0]!, text: "Reefs grow slowly." },
      segments[1]!,
      { ...segments[2]!, text: "B".repeat(600), locator: segments[0]!.locator },
    ],
  };
  const sources = await openSources(cite(0, 2));
  const toggle = sources.getByRole("button", { name: "Show full passage" });
  const [first, long] = [sources.getByText("Reefs grow slowly."), sources.getByText(/^B+$/)];
  expect(toggle.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(long).toHaveClass("line-clamp-6");
  fireEvent.click(toggle);
  expect(long).not.toHaveClass("line-clamp-6");
});

it("keeps adjacent native text and an image reading separate on the same page", async () => {
  const hybrid = makeRichHybridSource(documentId);
  const ingestion = hybrid.ingestion!;
  const native = ingestion.segmentEvidence.find(({ origin }) => origin === "native")!;
  const table = ingestion.segmentEvidence.find(({ kind }) => kind === "table")!;
  const nativeText = "The river water is expected to reach its highest level";
  const imageText = "in the sediment storage tank";
  const image: SourceSegmentEvidence = {
    segmentId: table.segmentId,
    kind: "text",
    origin: "ai",
    provenance: table.provenance,
    aiProvenance: table.aiProvenance,
    visualAssetIds: table.visualAssetIds,
    recoveredText: imageText,
    uncertainty: { level: "high", notes: ["The image is blurred."] },
  };
  source = {
    ...hybrid,
    status: "ready",
    warnings: [],
    segments: [
      { ...hybrid.segments[0]!, text: nativeText },
      { ...hybrid.segments[1]!, text: projectSourceSegmentText(image) },
    ],
    ingestion: { ...ingestion, segmentEvidence: [native, image], unresolvedVisuals: [] },
  };
  const sources = await openSources(
    source.segments.map(({ id: segmentId }) => ({ documentId, segmentId })),
  );
  expect(sources.getByText(nativeText)).toBeVisible();
  expect(sources.getByText(imageText)).toBeVisible();
  expect(sources.getByText("Read from image")).toBeVisible();
  expect(sources.queryByText(`${nativeText} ${imageText}`)).toBeNull();
});

it("keeps focus in Sources when Retry is replaced and Escape returns to the trigger", async () => {
  status = 503;
  const sources = await openSources(cite(0));
  const dialog = screen.getByRole("dialog", { name: "Sources" });
  const retry = sources.getByRole("button", { name: "Retry" });
  retry.focus();
  status = 200;
  fireEvent.click(retry);
  expect(dialog).toHaveFocus();
  expect(await sources.findByText(lines[0]![0])).toBeVisible();
  expect(dialog).toHaveFocus();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(dialog).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sources (1)" })).toHaveFocus();
});

it("says when a passage is missing and still shows the others", async () => {
  const sources = await openSources([
    ...cite(3),
    { documentId, segmentId: crypto.randomUUID() },
    { documentId, segmentId: crypto.randomUUID() },
  ]);
  expect(sources.getByText("Deltas form where sediment settles.")).toBeVisible();
  expect(sources.getByText("2 cited passages can't be found in this document.")).toBeVisible();
});

it("says when the cited source was removed, without offering a retry or a dead link", async () => {
  status = 404;
  const sources = await openSources(cite(0));
  expect(sources.getByText(/no longer in your library/)).toBeVisible();
  expect(sources.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(sources.queryByRole("link")).toBeNull();
});

it("links to a source that was cited as a whole", async () => {
  const sources = await openSources([{ documentId }]);
  expect(sources.getByText("Whole document")).toBeVisible();
  expect(sources.getByRole("link", { name: "Open in Source Library" })).toHaveAttribute(
    "href",
    "/sources?open=" + documentId,
  );
});

it("shows a cited table as a table instead of its stored text", async () => {
  source = makeRichHybridSource(documentId);
  const index = source.ingestion!.segmentEvidence.findIndex(({ kind }) => kind === "table");
  const sources = await openSources([{ documentId, segmentId: source.segments[index]!.id }]);
  expect(sources.getByRole("table", { name: "Table 1. Readings" })).toBeVisible();
  expect(sources.getByText("Read from image")).toBeVisible();
  expect(sources.queryByText(/\[TABLE/)).toBeNull();
});
