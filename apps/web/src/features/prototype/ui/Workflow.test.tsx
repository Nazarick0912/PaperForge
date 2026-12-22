import "../store/isolateTests";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ExportDialog, GenerationProgress } from "./Workflow";

afterEach(() => {
  vi.useRealTimers();
});
it("shows the current step and never completes after cancellation", () => {
  vi.useFakeTimers();
  const finish = vi.fn();
  const cancel = vi.fn();
  render(
    <GenerationProgress
      title="Creating a quiz"
      steps={["Reading", "Writing"]}
      onComplete={finish}
      onCancel={cancel}
    />,
  );
  act(() => vi.advanceTimersByTime(2500));
  expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "step");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  act(() => vi.runAllTimers());
  expect(cancel).toHaveBeenCalledOnce();
  expect(finish).not.toHaveBeenCalled();
});
it("prepares the selected format and waits for a final click before exporting", async () => {
  vi.useFakeTimers();
  const perform = vi.fn();
  const close = vi.fn();
  render(
    <ExportDialog
      open
      onClose={close}
      render={(id) => <span>{id} preview</span>}
      perform={perform}
      formats={[
        { id: "pdf", label: "Question paper", filename: "Paper.pdf" },
        {
          id: "xml",
          label: "Moodle XML",
          filename: "Quiz.xml",
          unit: "question",
          count: 7,
          actionLabel: "Download",
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByLabelText("Moodle XML"));
  fireEvent.click(screen.getByRole("button", { name: "Prepare export" }));
  expect(screen.getByRole("progressbar")).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("xml preview")).toBeInTheDocument();
  expect(screen.getByText("Quiz.xml")).toBeInTheDocument();
  expect(screen.getByText("7 questions")).toBeInTheDocument();
  expect(perform).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
  });
  expect(perform).toHaveBeenCalledWith("xml");
  expect(close).toHaveBeenCalledOnce();
});

it("opens with the requested format and gives a prepared deck a single footer action", () => {
  vi.useFakeTimers();
  render(
    <ExportDialog
      open
      onClose={vi.fn()}
      perform={vi.fn()}
      initialFormat="slides"
      formats={[
        { id: "pdf", label: "Print", filename: "Deck.pdf", actionLabel: "Print" },
        {
          id: "slides",
          label: "Slides",
          filename: "Deck.pptx",
          prepared: "Prepared with speaker notes.",
        },
      ]}
      render={(id) => <span>{id}</span>}
    />,
  );
  expect(screen.getByLabelText("Slides")).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Prepare export" }));
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("Prepared with speaker notes.")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Done" }).closest("footer")?.querySelectorAll("button"),
  ).toHaveLength(1);
});
