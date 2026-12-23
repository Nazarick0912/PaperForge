import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GenerationProgress, ExportDialog } from "./Workflow";
import { ApiError } from "../../lib/api/errors";
it("starts a real job once under StrictMode and ignores completion after Cancel", async () => {
  let finish!: (value: string) => void;
  const run = vi.fn((signal: AbortSignal) => {
    signal.throwIfAborted();
    return new Promise<string>((resolve) => {
      finish = resolve;
    });
  });
  const done = vi.fn(),
    cancel = vi.fn();
  render(
    <GenerationProgress title="Creating a quiz" run={run} onComplete={done} onCancel={cancel} />,
    { reactStrictMode: true },
  );
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(screen.getByRole("progressbar")).not.toHaveAttribute("value");
  preventDismissal();
  expect(run.mock.calls[0]![0].aborted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(run.mock.calls[0]![0].aborted).toBe(true);
  await act(async () => finish("Done"));
  expect(cancel).toHaveBeenCalledOnce();
  expect(done).not.toHaveBeenCalled();
});
it("shows the export failure and retries the selected format", async () => {
  const close = vi.fn();
  const perform = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError({ kind: "http", status: 409, message: "Save the quiz first." }),
    )
    .mockResolvedValueOnce(undefined);
  render(
    <ExportDialog
      open
      onClose={close}
      formats={[
        { id: "pdf", label: "PDF", filename: "Quiz.pdf" },
        { id: "xml", label: "Moodle", filename: "Quiz.xml" },
      ]}
      perform={perform}
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: "Moodle" }));
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Save the quiz first.");
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(perform.mock.calls).toEqual([["xml"], ["xml"]]);
});

function preventDismissal() {
  const dialog = screen.getByRole("dialog");
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  expect(dialog).toHaveAttribute("closedby", "none");
  fireEvent.click(dialog, { clientX: -1 });
  for (let i = 0; i < 2; i++) {
    expect(fireEvent.keyDown(dialog, { key: "Escape" })).toBe(false);
    expect(fireEvent(dialog, new Event("cancel", { cancelable: true }))).toBe(false);
  }
  dialog.removeAttribute("open");
  fireEvent(dialog, new Event("close"));
  expect(dialog).toHaveAttribute("open");
}
it("keeps a failed generation open until explicit cancellation", async () => {
  const cancel = vi.fn();
  render(
    <GenerationProgress
      title="Creating a quiz"
      run={async () => {
        throw new Error("Failed");
      }}
      onComplete={vi.fn()}
      onCancel={cancel}
    />,
  );
  await screen.findByRole("alert");
  preventDismissal();
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledOnce();
});
