import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QuizPage } from "../features/quiz/QuizPage";
import * as mockQuiz from "../features/quiz/generateMockQuiz";

afterEach(() => {
  vi.restoreAllMocks();
});

function renderQuizPage() {
  render(
    <MemoryRouter initialEntries={["/quiz"]}>
      <QuizPage />
    </MemoryRouter>,
  );

  const form = within(screen.getByRole("form", { name: "Quiz configuration" }));
  return {
    title: form.getByRole("textbox", { name: "Quiz title" }),
    mcqCount: form.getByRole("textbox", { name: "Multiple choice" }),
    trueFalseCount: form.getByRole("textbox", { name: "True/False" }),
    validate: form.getByRole("button", { name: "Validate settings" }),
    generate: form.getByRole("button", { name: "Generate mock quiz" }),
  };
}

describe("Module 2 mock quiz workflow", () => {
  it("displays sample quiz numbering, readable types, metadata and total marks", () => {
    renderQuizPage();

    expect(screen.getByText("Number of questions: 5")).toBeVisible();
    expect(screen.getByText("Total marks: 5")).toBeVisible();

    expect(screen.getByRole("heading", { name: "Question 1 — Multiple choice" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Question 2 — Fill-in-the-blank" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Question 3 — Short answer" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Question 4 — Short answer" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Question 5 — True/False" })).toBeVisible();

    expect(screen.getByText("Cognitive level: Remember")).toBeVisible();
    expect(screen.getByText("Difficulty: Easy")).toBeVisible();
    expect(screen.getAllByText("Marks: 1")).toHaveLength(5);

    expect(screen.getByText("What is photosynthesis?")).toBeVisible();
  });

  it("requires successful validation and displays a separate mock review", () => {
    const { title, mcqCount, trueFalseCount, validate, generate } = renderQuizPage();

    expect(generate).toBeDisabled();
    fireEvent.click(validate);
    expect(title).toBeInvalid();
    expect(generate).toBeDisabled();

    fireEvent.change(title, { target: { value: "Biology demo" } });
    fireEvent.change(mcqCount, { target: { value: "2" } });
    fireEvent.change(trueFalseCount, { target: { value: "1" } });
    expect(generate).toBeDisabled();

    fireEvent.click(validate);
    expect(generate).toBeEnabled();
    expect(screen.queryByRole("region", { name: "Mock quiz: Biology demo" })).toBeNull();

    fireEvent.click(generate);

    const mock = within(screen.getByRole("region", { name: "Mock quiz: Biology demo" }));
    expect(mock.getByText("Number of questions: 3")).toBeVisible();
    expect(mock.getByText("Total marks: 3")).toBeVisible();

    expect(mock.getByRole("heading", { name: "Question 1 — Multiple choice" })).toBeVisible();
    expect(mock.getByRole("heading", { name: "Question 2 — Multiple choice" })).toBeVisible();
    expect(mock.getByRole("heading", { name: "Question 3 — True/False" })).toBeVisible();

    expect(mock.getAllByText("Marks: 1")).toHaveLength(3);
    expect(mock.queryByText(/^Cognitive level:/i)).not.toBeInTheDocument();
    expect(mock.queryByText(/^Difficulty:/i)).not.toBeInTheDocument();
    expect(mock.getByText(/no documents were processed and no AI service was used/i)).toBeVisible();
    expect(
      mock.getByText("Which organelle carries out photosynthesis in plant cells?"),
    ).toBeVisible();
    expect(
      mock.getByText("Which gas supplies the carbon that plants use to build sugars?"),
    ).toBeVisible();
    expect(mock.getByText("Plant cells carry out cellular respiration.")).toBeVisible();

    const correctOption = mock.getByText("Chloroplast").closest("li");

    expect(correctOption).toHaveTextContent("Correct answer");

    expect(
      screen.getByRole("heading", { name: "Sample Quiz: Introduction to Biology" }),
    ).toBeVisible();
    expect(screen.getByText("Number of questions: 5")).toBeVisible();
    expect(screen.getByText("What is photosynthesis?")).toBeVisible();
  });

  it("passes the selected difficulty and marks to the actual demo generator", () => {
    const generator = vi.spyOn(mockQuiz, "generateMockQuiz");
    const { title, mcqCount, validate, generate } = renderQuizPage();
    const form = within(screen.getByRole("form", { name: "Quiz configuration" }));

    fireEvent.change(title, { target: { value: "Biology demo" } });
    fireEvent.change(mcqCount, { target: { value: "1" } });
    fireEvent.change(form.getByRole("combobox", { name: "Target difficulty (optional)" }), {
      target: { value: "hard" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Default marks per question (optional)" }), {
      target: { value: "2.5" },
    });
    fireEvent.click(validate);
    fireEvent.click(generate);

    expect(generator).toHaveBeenCalledOnce();
    expect(generator).toHaveBeenCalledWith(
      expect.objectContaining({ targetDifficulty: "hard", defaultMarksHundredths: 250 }),
    );
    expect(generator.mock.results[0]?.value).toMatchObject({
      ok: true,
      quiz: {
        questions: [expect.objectContaining({ difficulty: "hard", marksHundredths: 250 })],
      },
    });

    const review = within(screen.getByRole("region", { name: "Mock quiz: Biology demo" }));
    expect(review.getByRole("heading", { name: "Question 1 — Multiple choice" })).toBeVisible();
    expect(review.getByText("Difficulty: Hard")).toBeVisible();
    expect(review.getByText("Marks: 2.5")).toBeVisible();
    expect(review.getByText("Total marks: 2.5")).toBeVisible();
    expect(review.queryByText(/^Cognitive level:/i)).not.toBeInTheDocument();
    expect(
      review.getByText("Which organelle carries out photosynthesis in plant cells?"),
    ).toBeVisible();
  });

  it("calculates fractional total marks from all generated demo questions", () => {
    const { title, mcqCount, trueFalseCount, validate, generate } = renderQuizPage();
    const form = within(screen.getByRole("form", { name: "Quiz configuration" }));

    fireEvent.change(title, { target: { value: "Fractional marks demo" } });
    fireEvent.change(mcqCount, { target: { value: "2" } });
    fireEvent.change(trueFalseCount, { target: { value: "1" } });

    fireEvent.change(form.getByRole("textbox", { name: "Default marks per question (optional)" }), {
      target: { value: "2.5" },
    });

    fireEvent.click(validate);
    expect(generate).toBeEnabled();
    fireEvent.click(generate);

    const review = within(screen.getByRole("region", { name: "Mock quiz: Fractional marks demo" }));

    expect(review.getByText("Number of questions: 3")).toBeVisible();
    expect(review.getAllByText("Marks: 2.5")).toHaveLength(3);
    expect(review.getByText("Total marks: 7.5")).toBeVisible();

    expect(screen.getByText("Total marks: 5")).toBeVisible();
  });

  it("shows a capacity error and recovers after correcting and revalidating the count", () => {
    const { title, mcqCount, validate, generate } = renderQuizPage();

    fireEvent.change(title, { target: { value: "Biology demo" } });
    fireEvent.change(mcqCount, { target: { value: "4" } });
    fireEvent.click(validate);
    expect(generate).toBeEnabled();
    fireEvent.click(generate);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Multiple choice: 4 requested, 3 available.",
    );
    expect(screen.queryByRole("region", { name: "Mock quiz: Biology demo" })).toBeNull();
    expect(screen.getByText("Number of questions: 5")).toBeVisible();

    fireEvent.change(mcqCount, { target: { value: "3" } });
    expect(generate).toBeDisabled();
    fireEvent.click(validate);
    fireEvent.click(generate);

    expect(screen.queryByRole("alert")).toBeNull();
    const mock = within(screen.getByRole("region", { name: "Mock quiz: Biology demo" }));
    expect(mock.getByText("Number of questions: 3")).toBeVisible();
  });

  it("keeps the last result visible while edited settings await revalidation", () => {
    const { title, mcqCount, validate, generate } = renderQuizPage();

    fireEvent.change(title, { target: { value: "First draft" } });
    fireEvent.change(mcqCount, { target: { value: "1" } });
    fireEvent.click(validate);
    fireEvent.click(generate);

    fireEvent.change(title, { target: { value: "Second draft" } });
    fireEvent.change(mcqCount, { target: { value: "2" } });

    expect(generate).toBeDisabled();
    const firstMock = within(screen.getByRole("region", { name: "Mock quiz: First draft" }));
    expect(firstMock.getByText("Number of questions: 1")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Mock quiz: Second draft" })).toBeNull();

    fireEvent.click(validate);
    expect(generate).toBeEnabled();
    fireEvent.click(generate);

    expect(screen.queryByRole("region", { name: "Mock quiz: First draft" })).toBeNull();
    const secondMock = within(screen.getByRole("region", { name: "Mock quiz: Second draft" }));
    expect(secondMock.getByText("Number of questions: 2")).toBeVisible();
  });
});
