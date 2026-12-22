import "../store/isolateTests";
import { expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { seedDocs } from "../data";
import { Student } from "./Student";
import { CitationPill } from "./Citation";

it("keeps a typed answer through navigation, waits for self-marking and clears attempts on retry", () => {
  const doc = seedDocs.filter((d) => d.kind === "quiz").find((d) => d.id === "search")!;
  const blank = doc.questions.find((q) => q.type === "fillBlank")!;
  const essay = doc.questions.find((q) => q.type === "shortAnswer")!;
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  try {
    render(
      <MemoryRouter>
        <Student doc={{ ...doc, questions: [blank, essay] }} leave={() => {}} />
      </MemoryRouter>,
    );
    function click(name: string) {
      fireEvent.click(screen.getByRole("button", { name }));
    }
    const response = () => screen.getByRole("textbox");
    fireEvent.change(response(), { target: { value: "  " + blank.answers[0] + "  " } });
    click("Question 2");
    fireEvent.change(response(), { target: { value: "A student response" } });
    click("Check answer");
    expect(screen.getByText("Model answer")).toBeVisible();
    expect(screen.queryByText("Next question")).toBeNull();
    click("Not yet");
    click("Next question");
    expect(response()).toHaveValue("  " + blank.answers[0] + "  ");
    click("Check answer");
    click("View results");
    expect(screen.getByText(/Score: 1 of 3 marks/)).toBeVisible();
    expect(screen.getByText(/A student response/)).toBeVisible();
    click("Retry quiz");
    expect(response()).toHaveValue("");
    expect(screen.getByRole("button", { name: "Check answer" })).toBeDisabled();
  } finally {
    scroll.mockRestore();
  }
});
it("labels a missing source without a dangling link", () => {
  render(<CitationPill citation={{ sourceId: "removed", page: 3, snippet: "Old text" }} />);
  expect(screen.getByText("Source removed")).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
});

it.each(["mcq", "trueFalse"] as const)(
  "shows both the wrong selection and the correct %s option",
  (type) => {
    const doc = seedDocs.find((d) => d.kind === "quiz")!;
    const question = doc.questions.find((q) => q.type === type)!;
    if (question.type !== "mcq" && question.type !== "trueFalse")
      throw Error("Expected an option question");
    const answerIndex =
      question.type === "mcq"
        ? question.choices.findIndex((c) => c.id === question.correctChoiceId)
        : Number(!question.answer);
    render(
      <MemoryRouter>
        <Student doc={{ ...doc, questions: [question] }} leave={() => {}} />
      </MemoryRouter>,
    );
    const choices = screen.getAllByRole("radio");
    const wrong = choices[answerIndex === 0 ? 1 : 0]!;
    fireEvent.click(wrong);
    fireEvent.click(screen.getByRole("button", { name: "Check answer" }));
    expect(wrong).toBeChecked();
    expect(wrong.closest("label")).toContainElement(screen.getByLabelText("Incorrect option"));
    expect(choices[answerIndex]!.closest("label")).toContainElement(
      screen.getByLabelText("Correct option"),
    );
  },
);

it("opens a feedback citation without submitting, resumes scores and drops only changed answers", () => {
  const source = seedDocs.find((d) => d.kind === "quiz")!;
  const blank = source.questions.find((q) => q.type === "fillBlank")!;
  const essay = source.questions.find((q) => q.type === "shortAnswer")!;
  const quiz = { ...source, id: "resume", questions: [blank, essay] };
  const mount = (doc = quiz) =>
    render(
      <MemoryRouter>
        <Student doc={doc} leave={() => {}} />
      </MemoryRouter>,
    );
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const type = (value: string) =>
    fireEvent.change(screen.getByRole("textbox"), { target: { value } });
  let view = mount();
  type(blank.answers[0]!);
  click("Check answer");
  fireEvent.click(screen.getByRole("button", { name: /^(Slide |p\. )/ }));
  expect(screen.getByRole("link", { name: "Open source" })).toBeVisible();
  expect(screen.getByText("Question 1 of 2")).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  click("Next question");
  type("A written answer");
  click("Check answer");
  view.unmount();
  view = mount();
  expect(screen.getByRole("textbox")).toHaveValue("A written answer");
  click("Yes, it did");
  click("View results");
  const score = screen.getByText(/Score:/).textContent!;
  view.unmount();
  view = mount();
  expect(screen.getByText(score)).toBeVisible();
  expect(screen.getByText(/Your answer: A written answer/)).toBeVisible();
  view.unmount();
  const updated = { ...quiz, questions: [{ ...blank, prompt: "New prompt ____" }, essay] };
  view = mount(updated);
  expect(screen.getByText("1 checked")).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("");
  type(blank.answers[0]!);
  click("Check answer");
  click("View results");
  click("Retry quiz");
  view.unmount();
  mount(updated);
  expect(screen.getByText("0 checked")).toBeVisible();
});
