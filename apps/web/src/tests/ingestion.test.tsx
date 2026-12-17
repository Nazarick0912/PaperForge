import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IngestionPage } from "../features/ingestion/IngestionPage";

const capabilitiesPath = "/api/v1/sources/ingestion-capabilities";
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

function mockNativeCapabilities() {
  return Response.json({
    defaultMode: "native-only",
    hybridAvailable: false,
    unavailableReason: "Hybrid visual extraction is not enabled on this server.",
  });
}

function spyFetchWithNativeCapabilities() {
  const queue: Array<(url: string, init?: RequestInit) => Promise<Response> | Response> = [];
  let fallback: ((url: string, init?: RequestInit) => Promise<Response> | Response) | undefined;
  const recordedCalls: Array<[string, RequestInit | undefined]> = [];

  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === capabilitiesPath) {
      return mockNativeCapabilities();
    }
    if (url === "/api/v1/sources") {
      return Response.json({ sources: [] });
    }
    recordedCalls.push([url, init]);
    const next = queue.shift() ?? fallback;
    if (!next) {
      throw new Error(`Unexpected fetch call to ${url}`);
    }
    return await next(url, init);
  });

  const api = {
    spy,
    calls: recordedCalls,
    mockResolvedValue(response: Response) {
      fallback = () => response.clone();
      return api;
    },
    mockResolvedValueOnce(response: Response) {
      queue.push(() => response);
      return api;
    },
    mockRejectedValueOnce(error: unknown) {
      queue.push(() => Promise.reject(error));
      return api;
    },
    mockImplementation(fn: (url: string, init?: RequestInit) => Promise<Response> | Response) {
      fallback = fn;
      return api;
    },
    mockImplementationOnce(fn: (url: string, init?: RequestInit) => Promise<Response> | Response) {
      queue.push(fn);
      return api;
    },
  };
  return api;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function selectPdf() {
  const file = new File(["%PDF-1.7"], "class.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText(/Document file/i), { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "Upload and extract" }));
  return file;
}

it("submits FormData with browser framing, polls to completion and groups the fetched source by page", async () => {
  const fetcher = spyFetchWithNativeCapabilities()
    .mockResolvedValueOnce(Response.json({ jobId, status: "queued" }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ jobId, status: "extracting" }))
    .mockResolvedValueOnce(Response.json({ jobId, status: "completed", sourceId }))
    .mockResolvedValueOnce(Response.json({ source }));
  render(<IngestionPage />);
  const file = selectPdf();
  const [url, request] = fetcher.calls[0]!;
  expect(url).toBe("/api/v1/sources/upload");
  expect(request?.method).toBe("POST");
  expect((request?.headers as Headers).get("Content-Type")).toBeNull();
  expect((request?.headers as Headers).get("X-PaperForge-Intent")).toBe("ingestion");
  expect((request?.body as FormData).get("file")).toEqual(file);
  expect(await screen.findByText("Extracting native text")).toBeVisible();
  expect(await screen.findByText("Completed with limitations")).toBeVisible();
  expect(screen.getByText("Pages processed").nextElementSibling).toHaveTextContent("2");
  expect(screen.getByText("Words extracted").nextElementSibling).toHaveTextContent("6");
  expect(screen.getByText("Affected pages").nextElementSibling).toHaveTextContent("1");
  expect(screen.queryByText("Diagram was not recovered")).not.toBeInTheDocument();
  expect(screen.queryByText("Page two text")).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Advanced details"));
  expect(await screen.findByText("Page two text")).toBeVisible();
  expect(screen.getByLabelText("Persisted source ID")).toHaveValue(sourceId);
  expect(screen.getByRole("link", { name: "Draft slides from this PDF" })).toHaveAttribute(
    "href",
    `/slides?source=${sourceId}`,
  );
  expect(
    within(screen.getByRole("region", { name: "Page 2" })).getByText("Page two text"),
  ).toBeVisible();
  expect(screen.getByText("Diagram was not recovered")).toBeVisible();
  expect(screen.getByText("partial")).toBeVisible();
  expect(fetcher.calls.map(([path]) => path)).toEqual([
    "/api/v1/sources/upload",
    jobPath,
    jobPath,
    sourcePath,
  ]);
});

it("requests cancellation with intent and stops polling on unmount without cancelling the job again", async () => {
  let poll: AbortSignal | undefined;
  const fetcher = spyFetchWithNativeCapabilities().mockImplementation(async (_path, request) => {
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
  const requests = fetcher.calls.filter(([, req]) => req?.method === "DELETE");
  expect(requests).toHaveLength(1);
  expect(requests[0]![0]).toBe(jobPath);
  expect((requests[0]![1]?.headers as Headers).get("X-PaperForge-Intent")).toBe("ingestion");
  view.unmount();
  expect(poll?.aborted).toBe(true);
  expect(fetcher.calls).toHaveLength(3);
});

it("retrieves a previously saved unusable scan with an honest empty-text state", async () => {
  const fetcher = spyFetchWithNativeCapabilities().mockResolvedValue(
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
  expect(await screen.findByText("Failed")).toBeVisible();
  expect(screen.getByText(/selectable text/)).toBeVisible();
  expect(screen.queryByRole("link", { name: /slides|lecture summary/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Advanced details"));
  expect(await screen.findByText(/No usable native text was recovered/)).toBeVisible();
  expect(screen.getByText("unusable")).toBeVisible();
  expect(screen.queryByText("Recovered native text")).not.toBeInTheDocument();
  expect(fetcher.calls[0]?.[0]).toBe(sourcePath);
});

const uploadPath = "/api/v1/sources/upload";
const admitted = () => Response.json({ jobId, status: "queued" }, { status: 202 });
const completed = () => Response.json({ jobId, status: "completed", sourceId });
const httpError = (status: number) =>
  Response.json({ error: { code: "HTTP_ERROR", message: "Status unavailable." } }, { status });

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

it.each([1, 3])(
  "recovers after %s transient status failures with only one upload",
  async (failures) => {
    vi.useFakeTimers();
    const fetcher = spyFetchWithNativeCapabilities().mockResolvedValueOnce(admitted());
    fetcher.mockRejectedValueOnce(new TypeError("Network failure"));
    for (let i = 1; i < failures; i++)
      fetcher.mockResolvedValueOnce(httpError(i === 1 ? 503 : 429));
    fetcher.mockResolvedValueOnce(completed()).mockResolvedValueOnce(Response.json({ source }));
    render(<IngestionPage />);
    selectPdf();
    await tick(0);
    await tick(150);
    expect(screen.getByText(/Retrying job status/)).toBeVisible();
    await tick(6000);
    await tick(0);
    fireEvent.click(screen.getByText("Advanced details"));
    expect(screen.getByText("Page two text")).toBeVisible();
    expect(screen.getByLabelText("Persisted source ID")).toHaveValue(sourceId);
    expect(screen.queryByText(/Retrying job status/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload and extract" })).toBeEnabled();
    expect(fetcher.calls.map(([url]) => url)).toEqual([
      uploadPath,
      ...Array<string>(failures + 1).fill(jobPath),
      sourcePath,
    ]);
  },
);

it("stops at the original deadline even with a pending GET, then manually resumes the same job", async () => {
  vi.useFakeTimers();
  let pending: AbortSignal | null | undefined;
  let inFlight = 0;
  let highest = 0;
  const fetcher = spyFetchWithNativeCapabilities()
    .mockResolvedValueOnce(admitted())
    .mockRejectedValueOnce(new TypeError("Network failure"))
    .mockImplementation(async (_path, request) => {
      highest = Math.max(highest, ++inFlight);
      return new Promise<Response>((_resolve, reject) => {
        pending = request?.signal;
        pending?.addEventListener(
          "abort",
          () => {
            inFlight--;
            reject(new Error("request aborted"));
          },
          { once: true },
        );
      });
    });
  render(<IngestionPage />);
  selectPdf();
  await tick(0);
  await tick(310_000);
  expect(pending?.aborted).toBe(true);
  expect(highest).toBe(1);
  expect(screen.getByText(/Status updates timed out/)).toBeVisible();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(screen.getByText(jobId)).toBeVisible();
  const calls = fetcher.calls.length;
  await tick(10_000);
  expect(fetcher.calls).toHaveLength(calls);
  fetcher.mockResolvedValueOnce(completed()).mockResolvedValueOnce(Response.json({ source }));
  fireEvent.click(screen.getByRole("button", { name: "Retry status" }));
  await tick(0);
  await tick(150);
  await tick(0);
  fireEvent.click(screen.getByText("Advanced details"));
  expect(screen.getByText("Page two text")).toBeVisible();
  expect(fetcher.calls.filter(([url]) => url === uploadPath)).toHaveLength(1);
  expect(fetcher.calls.slice(calls).map(([url]) => url)).toEqual([jobPath, sourcePath]);
});

it.each([404, 403, "invalid"] as const)(
  "pauses on permanent status failure (%s)",
  async (status) => {
    vi.useFakeTimers();
    const fetcher = spyFetchWithNativeCapabilities()
      .mockResolvedValueOnce(admitted())
      .mockResolvedValueOnce(
        status === "invalid" ? Response.json({ status: "done" }) : httpError(status),
      );
    render(<IngestionPage />);
    selectPdf();
    await tick(0);
    await tick(6000);
    expect(screen.getByText(/last known job state could not be refreshed/)).toBeVisible();
    if (status === 404) expect(screen.getByText(/may have expired/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry status" })).toBeEnabled();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(fetcher.calls).toHaveLength(2);
  },
);

it("clears a scheduled retry on unmount without sending server cancellation", async () => {
  vi.useFakeTimers();
  const fetcher = spyFetchWithNativeCapabilities()
    .mockResolvedValueOnce(admitted())
    .mockRejectedValueOnce(new TypeError("Offline"));
  const view = render(<IngestionPage />);
  selectPdf();
  await tick(0);
  await tick(150);
  expect(screen.getByText(/Retrying job status/)).toBeVisible();
  view.unmount();
  await tick(310_000);
  expect(fetcher.calls.map(([url, req]) => [url, req?.method])).toEqual([
    [uploadPath, "POST"],
    [jobPath, "GET"],
  ]);
});

it("ignores a previous job's delayed cancellation response after an explicit new upload", async () => {
  vi.useFakeTimers();
  let finishCancel!: (response: Response) => void;
  const fetcher = spyFetchWithNativeCapabilities()
    .mockResolvedValueOnce(admitted())
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finishCancel = resolve;
        }),
    )
    .mockResolvedValueOnce(httpError(404))
    .mockResolvedValueOnce(Response.json({ jobId: sourceId, status: "queued" }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ jobId: sourceId, status: "extracting" }));
  render(<IngestionPage />);
  selectPdf();
  await tick(0);
  fireEvent.click(screen.getByRole("button", { name: "Cancel ingestion" }));
  await tick(150);
  expect(screen.getByText(/may have expired/)).toBeVisible();
  selectPdf();
  await tick(0);
  await tick(150);
  await act(async () => {
    finishCancel(completed());
  });
  expect(screen.getByText("Extracting native text")).toBeVisible();
  expect(screen.queryByLabelText("Persisted source ID")).not.toBeInTheDocument();
  expect(fetcher.calls.map(([url]) => url)).toEqual([
    uploadPath,
    jobPath,
    jobPath,
    uploadPath,
    "/api/v1/ingestion-jobs/" + sourceId,
  ]);
});

it("ignores a late cancellation response after a poll completes and keeps the original source ID on retrieval failure", async () => {
  vi.useFakeTimers();
  let finishCancel!: (response: Response) => void;
  const fetcher = spyFetchWithNativeCapabilities()
    .mockResolvedValueOnce(admitted())
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finishCancel = resolve;
        }),
    )
    .mockResolvedValueOnce(completed())
    .mockRejectedValueOnce(new TypeError("Could not retrieve source"));
  render(<IngestionPage />);
  selectPdf();
  await tick(0);
  fireEvent.click(screen.getByRole("button", { name: "Cancel ingestion" }));
  await tick(150);
  expect(screen.getByText("Ingestion completed")).toBeVisible();
  expect(screen.getByLabelText("Persisted source ID")).toHaveValue(sourceId);
  await act(async () => {
    finishCancel(Response.json({ jobId, status: "completed", sourceId: jobId }));
  });
  expect(screen.getByLabelText("Persisted source ID")).toHaveValue(sourceId);
  expect(fetcher.calls).toHaveLength(4);
  fetcher.mockResolvedValueOnce(Response.json({ source }));
  fireEvent.click(screen.getByRole("button", { name: "Retry source retrieval" }));
  await tick(0);
  fireEvent.click(screen.getByText("Advanced details"));
  expect(screen.getByText("Page two text")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(fetcher.calls.map(([url]) => url)).toEqual([
    uploadPath,
    jobPath,
    jobPath,
    sourcePath,
    sourcePath,
  ]);
});
