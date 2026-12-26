import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { clearNotices, toast, toastWarning } from "../../lib/workspace/notifications";
import { GenerationProgress, ExportDialog, Toaster } from "./Workflow";
import { MemoryRouter } from "react-router";
import { ApiError } from "../../lib/api/errors";
import { newExam, newLeaf } from "../../lib/workspace/factories";
import { useLayoutEffect, useRef, useState } from "react";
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
  expect(screen.getByRole("status")).toHaveTextContent("Creating a quiz");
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
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Save the quiz first.");
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(perform.mock.calls.map(([id]) => id)).toEqual(["xml", "xml"]);
});

it("ends every listed issue with one full stop", () => {
  const doc = newExam("");
  const section = doc.sections[0]!;
  const leaf = newLeaf();
  leaf.prompt = "Simplify $$x$$";
  leaf.marksHundredths = "";
  section.items = [leaf];
  section.answeringPolicy = { mode: "choose", requiredCount: 1 };
  render(
    <MemoryRouter>
      <ExportDialog
        open
        doc={doc}
        onClose={vi.fn()}
        formats={[{ id: "pdf", label: "PDF", filename: "Exam.pdf" }]}
        perform={vi.fn()}
      />
    </MemoryRouter>,
  );
  const issues = screen.getAllByRole("link").map((link) => link.textContent!.trim());
  expect(issues).toContain("The exam needs a title.");
  expect(issues).toContain(
    "Question 1 has unfinished text or maths. Fill empty lines and put display equations on their own line.",
  );
  expect(issues.some((text) => text.endsWith("Otherwise choose Answer all."))).toBe(true);
  for (const text of issues) expect(text).toMatch(/[^.]\.$/);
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

it("offers another way forward for the failures it applies to", async () => {
  const refused = new ApiError({ kind: "http", status: 422, message: "The paper is too long." });
  const run = vi
    .fn()
    .mockRejectedValueOnce(new ApiError({ kind: "http", status: 503, message: "Busy." }))
    .mockRejectedValueOnce(refused);
  const onSelect = vi.fn();
  render(
    <GenerationProgress
      title="Reading the past paper"
      run={run}
      onComplete={vi.fn()}
      onCancel={vi.fn()}
      fallback={(error) =>
        error === refused ? { label: "Try offline extraction", onSelect } : undefined
      }
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Busy.");
  expect(screen.queryByRole("button", { name: "Try offline extraction" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("The paper is too long."),
  );
  expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Try offline extraction" }));
  expect(onSelect).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  "restores focus to the re-enabled generation trigger unless focus moves elsewhere (%s)",
  async (moveFocus) => {
    function Composer() {
      const [open, setOpen] = useState(false);
      const [closed, setClosed] = useState(false);
      const heading = useRef<HTMLHeadingElement>(null);
      useLayoutEffect(() => {
        if (closed && moveFocus) heading.current?.focus();
      }, [closed]);
      return (
        <>
          <h1 ref={heading} tabIndex={-1}>
            Composer
          </h1>
          <button disabled={open} onClick={() => setOpen(true)}>
            Generate
          </button>
          {open && (
            <GenerationProgress
              title="Creating a quiz"
              run={() => new Promise(() => {})}
              onComplete={vi.fn()}
              onCancel={() => {
                setOpen(false);
                setClosed(true);
              }}
            />
          )}
        </>
      );
    }
    render(<Composer />);
    const trigger = screen.getByRole("button", { name: "Generate" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(trigger).toBeDisabled();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);
    expect(trigger).toBeEnabled();
    await waitFor(() =>
      expect(moveFocus ? screen.getByRole("heading", { name: "Composer" }) : trigger).toHaveFocus(),
    );
  },
);

it("delays fast saves for 300 ms but starts immediately and aborts even during the delay", async () => {
  vi.useFakeTimers();
  try {
    let signal!: AbortSignal;
    const job = (
      <GenerationProgress
        delay
        title="Saving draft"
        run={async (s) => {
          signal = s;
          return new Promise(() => {});
        }}
        onCancel={vi.fn()}
        onComplete={vi.fn()}
      />
    );
    const quick = render(job);
    await act(async () => vi.advanceTimersByTimeAsync(299));
    expect(screen.queryByRole("dialog")).toBeNull();
    quick.unmount();
    expect(signal.aborted).toBe(true);
    render(job);
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByRole("dialog")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(signal.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
it("announces only real steps and resets the 20 second message when saving starts", async () => {
  vi.useFakeTimers();
  try {
    let respond!: () => void, finish!: () => void;
    const response = new Promise<void>((resolve) => {
      respond = resolve;
    });
    const save = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const done = vi.fn();
    render(
      <GenerationProgress
        title="Creating slides"
        sources={["Algorithms"]}
        preview={<b>Networks</b>}
        steps={[
          { id: "deck", label: "Writing slides", state: "active" },
          { id: "save", label: "Save deck", state: "next" },
        ]}
        run={async (_signal, { saving }) => {
          await response;
          saving("Saving deck");
          await save;
        }}
        onCancel={vi.fn()}
        onComplete={done}
      />,
    );
    const dialog = screen.getByRole("dialog");
    const announcement = screen.getByRole("status");
    expect(announcement.textContent).toBe("Writing slides");
    expect(screen.getByText("Using Algorithms")).toBeVisible();
    expect(screen.getByText("Networks").closest('[aria-hidden="true"]')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(19999));
    expect(screen.queryByText(/Still working/)).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText(/Still working/)).toBeVisible();
    expect(announcement.textContent).toBe("Writing slides");
    await act(async () => respond());
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.getByText("Writing slides").closest("li")).toHaveTextContent("Done");
    expect(announcement.textContent).toBe("Saving deck");
    expect(screen.queryByText(/Still working/)).toBeNull();
    expect(done).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(done).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the Open source action available for eight seconds", async () => {
  vi.useFakeTimers();
  try {
    toast("Uploaded", vi.fn(), "Open source");
    render(<Toaster />);
    await act(async () => vi.advanceTimersByTimeAsync(7999));
    expect(screen.getByRole("button", { name: "Open source" })).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.queryByRole("button", { name: "Open source" })).toBeNull();
  } finally {
    act(clearNotices);
    vi.useRealTimers();
  }
});

it("keeps independent eight-second Undo actions for rewrites and deletions", async () => {
  vi.useFakeTimers();
  try {
    const rewrite = vi.fn();
    const restore = vi.fn();
    toast("Rewrite reverted", rewrite, "Undo", 8000);
    render(<Toaster />);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    act(() => {
      toast("Question removed", restore, "Undo", 8000);
    });
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(screen.queryByText("Rewrite reverted")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(3999));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(restore).toHaveBeenCalledOnce();
    expect(rewrite).not.toHaveBeenCalled();
  } finally {
    act(clearNotices);
    vi.useRealTimers();
  }
});

it("expires an Undo notice after its remaining time when hover ends", () => {
  vi.useFakeTimers();
  try {
    toast("Question removed", vi.fn(), "Undo", 8000);
    render(<Toaster />);
    const notice = screen.getByRole("status");
    const countdown = notice.querySelector(".ed-toast-countdown");

    act(() => vi.advanceTimersByTime(5000));
    fireEvent.pointerEnter(notice);
    expect(countdown).toHaveStyle({ animationPlayState: "paused" });
    act(() => vi.advanceTimersByTime(9000));
    expect(notice).toBeVisible();

    fireEvent.pointerLeave(notice);
    expect(countdown).toHaveStyle({ animationPlayState: "running" });
    act(() => vi.advanceTimersByTime(2999));
    expect(notice).toBeVisible();
    act(() => vi.advanceTimersByTime(1));
    expect(notice).not.toBeInTheDocument();
  } finally {
    act(clearNotices);
    vi.useRealTimers();
  }
});

it("keeps a hovered notice paused until keyboard focus leaves both controls", () => {
  vi.useFakeTimers();
  try {
    toast("Question removed", vi.fn(), "Undo", 8000);
    render(
      <Toaster>
        <button type="button">Outside</button>
      </Toaster>,
    );
    const notice = screen.getByRole("status");
    const countdown = notice.querySelector(".ed-toast-countdown");
    const undo = within(notice).getByRole("button", { name: "Undo" });
    const dismiss = within(notice).getByRole("button", { name: "Dismiss" });

    act(() => vi.advanceTimersByTime(5000));
    fireEvent.pointerEnter(notice);
    act(() => undo.focus());
    fireEvent.pointerLeave(notice);
    act(() => vi.advanceTimersByTime(9000));
    expect(undo).toHaveFocus();
    expect(countdown).toHaveStyle({ animationPlayState: "paused" });

    act(() => dismiss.focus());
    act(() => vi.advanceTimersByTime(9000));
    expect(dismiss).toHaveFocus();
    expect(countdown).toHaveStyle({ animationPlayState: "paused" });

    act(() => screen.getByRole("button", { name: "Outside" }).focus());
    expect(countdown).toHaveStyle({ animationPlayState: "running" });
    act(() => vi.advanceTimersByTime(2999));
    expect(notice).toBeVisible();
    act(() => vi.advanceTimersByTime(1));
    expect(notice).not.toBeInTheDocument();
  } finally {
    act(clearNotices);
    vi.useRealTimers();
  }
});

it("uses distinct visible icons for Undo, warnings and information", () => {
  toast("Question removed", vi.fn());
  toastWarning("Copy unavailable", vi.fn(), "Copy saved version");
  toast("Source uploaded", vi.fn(), "Open source");
  toast("Saved");
  render(<Toaster />);

  for (const [message, icon] of [
    ["Question removed", "rotate-ccw"],
    ["Copy unavailable", "circle-alert"],
    ["Source uploaded", "check"],
    ["Saved", "check"],
  ] as const) {
    const notice = screen.getByText(message).closest('[role="status"]');
    expect(notice?.querySelector(`svg.lucide-${icon}`)).toBeVisible();
  }
  act(clearNotices);
});
