import "./isolateTests";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { seedDocs } from "../data";
import { useProposal } from "../ui/Rewrite";
import type { Quiz } from "../types";
import { useDraftEditor } from "./useDraftEditor";
import { addDoc, getWorkspace, loadWorkspace, quizMarks } from "./workspace";

afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers();
  const quiz = seedDocs.find((d) => d.kind === "quiz")!;
  const doc = { ...quiz, id: crypto.randomUUID() };
  addDoc(doc);
  return doc;
}
function Review({ id, index = 0 }: { id: string; index?: number }) {
  const editor = useDraftEditor<Quiz>(id);
  const q = editor.doc!.questions[index]!;
  const { value, edit, suggest, bar } = useProposal(id, q, (next) =>
    editor.update((d) => {
      d.questions[index] = next;
    }),
  );
  return (
    <>
      <button
        onClick={() =>
          suggest((previous) => {
            const origin = ["alternative1", "alternative2"].find((s) => !previous.has(s));
            return origin ? { ...q, origin, prompt: origin, marks: 8 } : q;
          }, "New question")
        }
      >
        Suggest
      </button>
      <input
        aria-label="Prompt"
        value={(value ?? q).prompt}
        onChange={(e) => value && edit({ ...value, prompt: e.target.value })}
      />
      {bar("question")}
      <button
        onClick={() =>
          editor.update((d) => {
            d.title = "Renamed";
          })
        }
      >
        Rename
      </button>
      <button
        onClick={() =>
          editor.update((d) => {
            d.questions.shift();
          })
        }
      >
        Delete first
      </button>
      <button onClick={editor.save}>Save</button>
      <button disabled={!editor.canUndo} onClick={editor.undo}>
        Undo
      </button>
    </>
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  act(() => vi.advanceTimersByTime(1400));
}
it("keeps proposal edits separate across saving and remount, then commits one undo step", () => {
  const doc = setup();
  const view = render(<Review id={doc.id} />);
  click("Suggest");
  fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "My own prompt" } });
  click("Save");
  const loaded = loadWorkspace();
  expect(loaded.workingCopies[doc.id]).toBeUndefined();
  expect(loaded.docs.find((d) => d.id === doc.id)).toMatchObject({ questions: doc.questions });
  expect(loaded.reviews?.[doc.id]?.[doc.questions[0]!.id]?.pending?.item).toMatchObject({
    prompt: "My own prompt",
    marks: 8,
  });
  view.unmount();
  render(<Review id={doc.id} />);
  expect(screen.getByLabelText("Prompt")).toHaveValue("My own prompt");
  expect(screen.getByText("Undo")).toBeDisabled();
  click("Keep");
  const draft = getWorkspace().workingCopies[doc.id] as Quiz;
  expect(quizMarks(draft)).toBe(quizMarks(doc) - doc.questions[0]!.marks + 8);
  expect(draft.questions[0]!.prompt).toBe("My own prompt");
  click("Undo");
  expect(screen.getByLabelText("Prompt")).toHaveValue(doc.questions[0]!.prompt);
  expect(screen.getByText("Undo")).toBeDisabled();
  expect(screen.queryByText("Keep")).toBeNull();
});
it("undoes a pending edit before an earlier document change and forgets rejected edits", () => {
  const doc = setup();
  render(<Review id={doc.id} />);
  click("Rename");
  click("Suggest");
  const prompt = screen.getByLabelText("Prompt");
  fireEvent.change(prompt, { target: { value: "Unapproved" } });
  click("Undo");
  expect(prompt).toHaveValue("alternative1");
  fireEvent.keyDown(window, { ctrlKey: true, key: "y" });
  expect(prompt).toHaveValue("Unapproved");
  expect(getWorkspace().workingCopies[doc.id]).toMatchObject({
    title: "Renamed",
    questions: doc.questions,
  });
  click("Revert");
  click("Undo");
  expect(getWorkspace().workingCopies[doc.id]).toBeUndefined();
  expect(screen.getByText("Undo")).toBeDisabled();
});
it("does not reserve a deleted item's proposed question while retaining it for undo", () => {
  const doc = setup();
  render(<Review id={doc.id} />);
  click("Suggest");
  click("Delete first");
  click("Suggest");
  expect(screen.getByLabelText("Prompt")).toHaveValue("alternative1");
  click("Revert");
  click("Undo");
  expect(screen.getByLabelText("Prompt")).toHaveValue("alternative1");
  expect(screen.getByText("Keep")).toBeEnabled();
});
it("releases rejected suggestions to other questions and cycles only the current question", () => {
  const doc = setup();
  const view = render(<Review id={doc.id} />);
  for (const [index, expected] of [
    [0, 1],
    [1, 1],
    [0, 2],
    [0, 1],
  ] as const) {
    view.rerender(<Review id={doc.id} index={index} />);
    click("Suggest");
    expect(screen.getByLabelText("Prompt")).toHaveValue("alternative" + expected);
    click("Revert");
    expect(screen.getByLabelText("Prompt")).toHaveValue(doc.questions[index]!.prompt);
    expect(screen.getByText("Undo")).toBeDisabled();
  }
});
