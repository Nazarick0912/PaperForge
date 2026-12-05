import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IngestionPage } from "../features/ingestion/IngestionPage";

const jobId = "10000000-0000-4000-8000-000000000000";
const sourceId = "20000000-0000-4000-8000-000000000000";
const source = {
  id: sourceId,
  fileName: "class.pdf",
  format: "pdf",
  status: "partial",
  segments: [
    {
      id: "30000000-0000-4000-8000-000000000001",
      text: "Page one text",
      locator: { kind: "pdf-page", pageNumber: 1 },
    },
    {
      id: "30000000-0000-4000-8000-000000000002",
      text: "Page two text",
      locator: { kind: "pdf-page", pageNumber: 2 },
    },
  ],
  warnings: [
    {
      code: "OMITTED_VISUAL_CONTENT",
      message: "Diagram was not recovered",
      locator: { kind: "pdf-page", pageNumber: 2 },
    },
  ],
};
const jobPath = "/api/v1/ingestion-jobs/" + jobId;
const sourcePath = "/api/v1/sources/" + sourceId;

afterEach(() => vi.restoreAllMocks());

function selectPdf() {
  const file = new File(["%PDF-1.7"], "class.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText("PDF file"), { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "Upload and extract" }));
  return file;
}

it("submits FormData with browser framing, polls to completion and groups the fetched source by page", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ jobId, status: "queued" }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ jobId, status: "extracting" }))
    .mockResolvedValueOnce(Response.json({ jobId, status: "completed", sourceId }))
    .mockResolvedValueOnce(Response.json({ source }));
  render(<IngestionPage />);
  const file = selectPdf();
  const [url, request] = fetcher.mock.calls[0]!;
  expect(url).toBe("/api/v1/sources/upload");
  expect(request?.method).toBe("POST");
  expect((request?.headers as Headers).get("Content-Type")).toBeNull();
  expect((request?.headers as Headers).get("X-PaperForge-Intent")).toBe("ingestion");
  expect((request?.body as FormData).get("file")).toEqual(file);
  expect(await screen.findByText("Extracting native text")).toBeVisible();
  expect(await screen.findByLabelText("Persisted source ID")).toHaveValue(sourceId);
  expect(
    within(screen.getByRole("region", { name: "Page 2" })).getByText("Page two text"),
  ).toBeVisible();
  expect(screen.getByText("Diagram was not recovered")).toBeVisible();
  expect(screen.getByText("partial")).toBeVisible();
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
    "/api/v1/sources/upload",
    jobPath,
    jobPath,
    sourcePath,
  ]);
});

it("requests cancellation with intent and stops polling on unmount without cancelling the job again", async () => {
  let poll: AbortSignal | undefined;
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (_path, request) => {
    if (request?.method === "POST")
      return Response.json({ jobId, status: "queued" }, { status: 202 });
    if (request?.method === "DELETE") return Response.json({ jobId, status: "cancelling" });
    poll = request?.signal ?? undefined;
    return new Promise((_resolve, reject) => {
      poll?.addEventListener("abort", () => reject(new Error("poll aborted")), { once: true });
    });
  });
  const view = render(<IngestionPage />);
  selectPdf();
  await waitFor(() => expect(poll).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Cancel ingestion" }));
  expect(await screen.findByText("Cancelling and waiting for cleanup")).toBeVisible();
  const requests = fetcher.mock.calls.filter(([, req]) => req?.method === "DELETE");
  expect(requests).toHaveLength(1);
  expect(requests[0]![0]).toBe(jobPath);
  expect((requests[0]![1]?.headers as Headers).get("X-PaperForge-Intent")).toBe("ingestion");
  view.unmount();
  expect(poll?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("retrieves a previously saved unusable scan with an honest empty-text state", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      source: {
        ...source,
        status: "unusable",
        segments: [],
        warnings: [{ code: "NO_USABLE_TEXT", message: "Image-only page" }],
      },
    }),
  );
  render(<IngestionPage />);
  fireEvent.change(screen.getByLabelText("Retrieve a saved source"), {
    target: { value: sourceId },
  });
  fireEvent.click(screen.getByRole("button", { name: "Retrieve" }));
  expect(await screen.findByText(/No usable native text was recovered/)).toBeVisible();
  expect(screen.getByText("unusable")).toBeVisible();
  expect(screen.queryByText("Recovered native text")).not.toBeInTheDocument();
  expect(fetcher.mock.calls[0]?.[0]).toBe(sourcePath);
});
