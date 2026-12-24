import { render, screen } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import {
  projectSourceSegmentText,
  type SlideFigure,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { SourceFigure } from "./SourceFigure";

const documentId = crypto.randomUUID(),
  segmentId = crypto.randomUUID(),
  assetId = crypto.randomUUID();
const figure: SlideFigure = {
  kind: "figure",
  assetId,
  citation: { documentId, segmentId },
  altText: "A colour grid",
};
const provenance = { kind: "pdf", pageNumber: 1, granularity: "page" } as const;
const observation: SourceSegmentEvidence = {
  segmentId,
  kind: "figure",
  origin: "native",
  provenance,
  visualAssetIds: [assetId],
  figure: { caption: "Grid", components: [], relationships: [], visibleLabels: [] },
};
const source = {
  id: documentId,
  fileName: "test.pdf",
  format: "pdf",
  status: "ready",
  warnings: [],
  segments: [{ id: segmentId, text: projectSourceSegmentText(observation) }],
  ingestion: {
    version: 1,
    segmentEvidence: [observation],
    visualAssets: [
      {
        id: assetId,
        kind: "rendered-page",
        provenance,
        mimeType: "image/png",
        byteLength: 3,
        sha256: "a".repeat(64),
      },
    ],
    unresolvedVisuals: [],
    auxiliaryContent: [],
  },
};
afterEach(() => {
  vi.restoreAllMocks();
});

it("loads the owned source and image through the same-origin client and releases the object URL", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ source }))
    .mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }),
    );
  const make = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:verified");
  const release = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const { unmount } = render(<SourceFigure figure={figure} />);
  expect(await screen.findByRole("img", { name: figure.altText })).toHaveAttribute(
    "src",
    "blob:verified",
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    `/api/v1/sources/${documentId}/assets/${assetId}`,
    expect.objectContaining({ redirect: "error" }),
  );
  expect(make.mock.calls[0]![0]).toMatchObject({ size: 3, type: "image/png" });
  unmount();
  expect(release).toHaveBeenCalledWith("blob:verified");
});
it("keeps the alt text and an unavailable notice when the image is missing", async () => {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ source }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  render(<SourceFigure figure={figure} />);
  expect(await screen.findByText(/Figure unavailable/)).toHaveTextContent(figure.altText);
});
