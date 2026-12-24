import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, type Mock } from "vitest";
import { getWorkspace } from "../lib/workspace";

export function mockUploads(
  fetcher: Mock<typeof fetch>,
  filesToUpload: { fileName: string; id?: string; segmentId?: string }[],
) {
  const fallback = fetcher.getMockImplementation()!;
  const files = filesToUpload.map(({ fileName, id, segmentId }) => {
    const jobId = crypto.randomUUID();
    const source = {
      id: id ?? crypto.randomUUID(),
      fileName,
      format: "pdf",
      status: "ready",
      segments: [{ id: segmentId ?? crypto.randomUUID(), text: "Supporting teaching material." }],
      warnings: [],
    };
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { jobId, source, finish, pending, completed: false };
  });
  let next = 0;
  fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path === "/api/v1/auth/me") {
      const time = "2026-12-01T00:00:00Z";
      return Response.json({
        user: {
          id: getWorkspace().userId,
          displayName: "Educator",
          email: "educator@example.test",
          role: "educator",
          disabled: false,
          createdAt: time,
          updatedAt: time,
        },
      });
    }
    if (path === "/api/v1/sources/ingestion-capabilities")
      return Response.json({ defaultMode: "native-only", hybridAvailable: false });
    if (path === "/api/v1/sources/upload")
      return Response.json({ status: "queued", jobId: files[next++]!.jobId }, { status: 202 });
    if (path === "/api/v1/sources") {
      const uploaded = files
        .filter((file) => file.completed)
        .map(({ source }) => ({
          id: source.id,
          fileName: source.fileName,
          format: source.format,
          status: source.status,
          segmentCount: 1,
          warningCount: 0,
          retainedVisualCount: 0,
          unresolvedVisualCount: 0,
        }));
      return Response.json({ sources: uploaded });
    }
    for (const file of files) {
      if (path === "/api/v1/sources/" + file.source.id)
        return Response.json({ source: file.source });
      if (path === "/api/v1/ingestion-jobs/" + file.jobId) {
        await file.pending;
        file.completed = true;
        return Response.json({ status: "completed", jobId: file.jobId, sourceId: file.source.id });
      }
    }
    return fallback(url, init);
  });
  function waitForJob(index: number) {
    return waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        "/api/v1/ingestion-jobs/" + files[index]!.jobId,
        expect.anything(),
      ),
    );
  }
  return {
    async start() {
      fireEvent.click(screen.getByRole("button", { name: "Add sources" }));
      fireEvent.click(await screen.findByRole("button", { name: "Upload document" }));
      fireEvent.change(screen.getByLabelText("Documents"), {
        target: { files: files.map(({ source }) => new File(["PDF test data"], source.fileName)) },
      });
      await waitFor(() => expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled());
      fireEvent.click(screen.getByRole("button", { name: "Upload" }));
      await waitForJob(0);
    },
    finish: (index: number) => act(async () => files[index]!.finish()),
    waitForJob,
  };
}
