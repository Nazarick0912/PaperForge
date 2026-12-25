import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RewritePopover, type Labels } from "./RewritePopover";
import { QuestionLabels } from "./Rewrite";

it("shows only difficulty and its transitions under marks", () => {
  const current = { difficulty: "easy", cognitiveLevel: "understand" } as const;
  const { container, rerender } = render(<QuestionLabels current={{}} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<QuestionLabels current={{ cognitiveLevel: "understand" }} />);
  expect(container).toBeEmptyDOMElement();
  rerender(
    <QuestionLabels
      previous={{ cognitiveLevel: "understand" }}
      current={{ cognitiveLevel: "apply" }}
    />,
  );
  expect(container).toBeEmptyDOMElement();
  rerender(<QuestionLabels previous={current} current={current} />);
  expect(screen.getByText("Easy")).toBeVisible();
  expect(screen.queryByText("Understand")).toBeNull();
  expect(screen.queryByText(/→/)).toBeNull();
  rerender(
    <QuestionLabels
      previous={current}
      current={{ difficulty: "easy", cognitiveLevel: "analyze" }}
    />,
  );
  expect(screen.getByText("Easy")).toBeVisible();
  expect(screen.queryByText("Analyze")).toBeNull();
  expect(screen.queryByText(/→/)).toBeNull();
  rerender(
    <QuestionLabels
      previous={current}
      current={{ difficulty: "hard", cognitiveLevel: "analyze" }}
    />,
  );
  expect(screen.getByText("Easy → Hard")).toBeVisible();
  expect(screen.getByText("Difficulty: Easy to Hard")).toBeInTheDocument();
  expect(screen.queryByText(/Understand|Analyze/)).toBeNull();
  rerender(<QuestionLabels previous={current} current={{}} />);
  expect(screen.getByText("Easy → Any")).toBeVisible();
  expect(screen.queryByText(/Understand/)).toBeNull();
  rerender(<QuestionLabels previous={{}} current={current} />);
  expect(screen.getByText("Any → Easy")).toBeVisible();
  expect(screen.queryByText(/Understand/)).toBeNull();
});

function openQuestion(current: Labels = {}, maxLength = 2000) {
  const run = vi.fn();
  const saveLabels = vi.fn();
  render(
    <RewritePopover current={current} run={run} saveLabels={saveLabels} maxLength={maxLength} />,
  );
  const trigger = screen.getByRole("button", { name: "Rewrite" });
  fireEvent.click(trigger);
  const panel = within(screen.getByRole("dialog"));
  return {
    trigger,
    run,
    saveLabels,
    difficulty: panel.getByLabelText("Difficulty"),
    cognitive: panel.getByLabelText("Cognitive level"),
    text: panel.getByRole("textbox"),
    primary: panel.getByRole("button", { name: "Rewrite" }),
  };
}

function change(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}

it.each([
  ["easy", "easy", "harder", "Medium"],
  ["medium", "medium", "harder", "Hard"],
  ["hard", "hard", "harder", "Hard"],
  ["hard", "hard", "easier", "Medium"],
  ["medium", "medium", "easier", "Easy"],
  ["easy", "easy", "easier", "Easy"],
  [undefined, "", "easier", ""],
  [undefined, "", "harder", ""],
  [undefined, "hard", "easier", null],
  [undefined, "easy", "harder", null],
  [undefined, "medium", "easier", "Medium"],
  ["easy", "medium", "easier", null],
  ["hard", "medium", "harder", null],
  ["medium", "hard", "easier", null],
  ["medium", "easy", "harder", null],
  ["easy", "hard", "harder", "Hard"],
  ["hard", "easy", "easier", "Easy"],
] as const)("from %s with %s selected, %s targets %s", (difficulty, selected, action, expected) => {
  const form = openQuestion({ difficulty });
  change(form.difficulty, selected);
  const name = "Make it " + action;
  const button = screen.getByRole("button", { name: name + (expected ? " + " + expected : "") });
  fireEvent.click(button);
  if (expected === null) {
    expect(button).toBeDisabled();
    expect(form.run).not.toHaveBeenCalled();
  } else {
    expect(form.run).toHaveBeenCalledWith({
      label: name,
      instruction: name,
      ...(expected && { target: { difficulty: expected.toLowerCase() } }),
    });
  }
});

it("starts on current labels, keeps Enter on selects and restores focus on Escape", () => {
  const form = openQuestion({ difficulty: "easy", cognitiveLevel: "apply" });
  expect(form.difficulty).toHaveFocus();
  expect(form.cognitive).toHaveValue("apply");
  expect(screen.getByText("Applies to every option below.")).toBeVisible();
  change(form.cognitive, "create");
  fireEvent.keyDown(form.cognitive, { key: "Enter" });
  expect(form.run).not.toHaveBeenCalled();
  fireEvent.keyDown(form.cognitive, { key: "Escape" });
  expect(form.trigger).toHaveFocus();
  fireEvent.click(form.trigger);
  expect(screen.getByLabelText("Cognitive level")).toHaveValue("apply");
});

it("targets only edited dimensions and preserves preset and custom text verbatim", () => {
  const form = openQuestion({ difficulty: "medium", cognitiveLevel: "apply" });
  change(form.cognitive, "analyze");
  expect(form.primary).toHaveTextContent("Rewrite to match Analyze");
  change(form.text, "  Include units\n and marks. ");
  expect(form.primary).toHaveTextContent("Rewrite for Analyze");
  fireEvent.click(screen.getByRole("button", { name: "Different question + Analyze" }));
  expect(form.run).toHaveBeenCalledWith({
    label: "Different question",
    instruction: "Different question\n  Include units\n and marks. ",
    target: { cognitiveLevel: "analyze" },
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("submits both target labels without inventing custom text", () => {
  const form = openQuestion();
  change(form.difficulty, "hard");
  change(form.cognitive, "analyze");
  expect(form.primary).toHaveTextContent("Rewrite to match Hard · Analyze");
  fireEvent.click(form.primary);
  expect(form.run).toHaveBeenCalledWith(
    expect.objectContaining({
      instruction: "Rewrite this question to match the target level.",
      target: { difficulty: "hard", cognitiveLevel: "analyze" },
    }),
  );
});

it("saves cleared labels without a rewrite", () => {
  const form = openQuestion({ difficulty: "easy", cognitiveLevel: "create" });
  change(form.difficulty, "");
  expect(form.primary).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Save labels only" }));
  expect(form.saveLabels).toHaveBeenCalledWith({ cognitiveLevel: "create", difficulty: undefined });
  expect(form.run).not.toHaveBeenCalled();
});

it("sends explicit clears on Enter, allows Shift+Enter, and retains input after a rejection", () => {
  const form = openQuestion({ difficulty: "hard" });
  change(form.difficulty, "");
  change(form.text, "Use a diagram");
  form.run.mockReturnValueOnce("Choose a source");
  fireEvent.keyDown(form.text, { key: "Enter", shiftKey: true });
  expect(form.run).not.toHaveBeenCalled();
  fireEvent.keyDown(form.text, { key: "Enter" });
  expect(form.run).toHaveBeenCalledWith({
    label: "Rewrite",
    instruction: "Use a diagram",
    clear: ["difficulty"],
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Choose a source");
  expect(form.text).toHaveValue("Use a diagram");
});

it("keeps the instruction when a preset would exceed the limit", () => {
  const form = openQuestion({}, 20);
  change(form.text, "Keep answers");
  fireEvent.click(screen.getByRole("button", { name: "Different question" }));
  expect(form.run).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Shorten");
  expect(form.text).toHaveValue("Keep answers");
});

it("offers slide actions and replaces them with an unavailable reason", () => {
  const run = vi.fn(),
    improve = vi.fn();
  const { rerender } = render(<RewritePopover slide run={run} improve={improve} />);
  const trigger = screen.getByRole("button", { name: "Rewrite" });
  fireEvent.click(trigger);
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Improve wording" }));
  expect(improve).toHaveBeenCalledOnce();
  fireEvent.click(trigger);
  change(screen.getByRole("textbox"), "Use gravity");
  fireEvent.click(screen.getByRole("button", { name: "Add an example" }));
  expect(run).toHaveBeenCalledWith({
    label: "Add an example",
    instruction: "Add an example\nUse gravity",
  });
  rerender(<RewritePopover slide run={run} unavailable="Add a source first" />);
  fireEvent.click(trigger);
  expect(screen.getByRole("dialog")).toHaveTextContent("Add a source first");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText("Shorten")).toBeNull();
});
