import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { QuizGenerationForm } from "../features/quiz/QuizGenerationForm";
import { QuizPage } from "../features/quiz/QuizPage";

const SUCCESS_MESSAGE = "Quiz settings are valid.";
const TITLE_ERROR = "Quiz title must contain non-whitespace text";
const MISSING_COUNTS_ERROR = "Quiz generation configuration must request at least one question";
const INVALID_COUNT_ERROR = "Enter a whole number greater than zero within the supported range.";

function getQuizForm() {
  return within(screen.getByRole("form", { name: "Quiz configuration" }));
}

describe("Quiz generation form", () => {
  it("renders the demo source and all supported form controls", () => {
    render(<QuizGenerationForm />);

    const form = getQuizForm();
    expect(form.getByText("Introduction to Biology (synthetic demo source)")).toBeInTheDocument();
    expect(form.getByRole("textbox", { name: "Quiz title" })).toBeRequired();

    const counts = within(form.getByRole("group", { name: "Question counts" }));
    for (const name of ["Multiple choice", "True/False", "Fill-in-the-blank", "Short answer"]) {
      expect(counts.getByRole("textbox", { name })).toHaveValue("");
    }

    const levels = within(form.getByRole("group", { name: "Cognitive levels (optional)" }));
    for (const name of ["remember", "understand", "apply", "analyze", "evaluate", "create"]) {
      expect(levels.getByRole("checkbox", { name })).not.toBeChecked();
    }

    const difficulty = form.getByRole("combobox", { name: "Target difficulty (optional)" });
    expect(difficulty).toHaveValue("");
    expect(
      within(difficulty)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["No preference", "Easy", "Medium", "Hard"]);

    expect(
      form.getByRole("textbox", { name: "Default marks per question (optional)" }),
    ).toHaveValue("");

    expect(form.getByRole("button", { name: "Validate settings" })).toBeEnabled();
  });

  it("validates a configuration with multiple question types and cognitive levels", () => {
    render(<QuizGenerationForm />);

    const form = getQuizForm();
    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Biology practice" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
      target: { value: "2" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Short answer" }), {
      target: { value: "1" },
    });

    const remember = form.getByRole("checkbox", { name: "remember" });
    const apply = form.getByRole("checkbox", { name: "apply" });
    fireEvent.click(remember);
    fireEvent.click(apply);
    expect(remember).toBeChecked();
    expect(apply).toBeChecked();

    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));

    expect(form.getByText(SUCCESS_MESSAGE)).toBeInTheDocument();
  });

  it("accepts one question type with the other counts and cognitive levels left blank", () => {
    render(<QuizGenerationForm />);

    const form = getQuizForm();
    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Photosynthesis check" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "True/False" }), {
      target: { value: "1" },
    });
    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));

    expect(form.getByText(SUCCESS_MESSAGE)).toBeInTheDocument();
  });

  it("associates errors with the missing title and empty question-count group", () => {
    render(<QuizGenerationForm />);

    const form = getQuizForm();
    const title = form.getByRole("textbox", { name: "Quiz title" });
    const counts = form.getByRole("group", { name: "Question counts" });

    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));

    expect(title).toBeInvalid();
    expect(title).toHaveAccessibleDescription(TITLE_ERROR);
    expect(counts).toHaveAccessibleDescription(
      /quiz generation configuration must request at least one question/i,
    );
    expect(form.getByText(MISSING_COUNTS_ERROR)).toBeVisible();
    expect(form.queryByText(SUCCESS_MESSAGE)).not.toBeInTheDocument();
  });

  it.each(["0", "-1", "1.5", "abc"])("rejects %s as a question count", (value) => {
    render(<QuizGenerationForm />);

    const form = getQuizForm();
    const count = form.getByRole("textbox", { name: "Multiple choice" });
    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Biology practice" },
    });
    fireEvent.change(count, { target: { value } });
    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));

    expect(count).toBeInvalid();
    expect(count).toHaveAccessibleDescription(/within the supported range/i);
    expect(form.getByText(INVALID_COUNT_ERROR)).toBeVisible();
    expect(form.queryByText(SUCCESS_MESSAGE)).not.toBeInTheDocument();
  });

  it("clears the old error on edit and validates the corrected count on resubmission", () => {
    render(<QuizGenerationForm />);

    const form = getQuizForm();
    const count = form.getByRole("textbox", { name: "Multiple choice" });
    const submit = form.getByRole("button", { name: "Validate settings" });
    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Biology practice" },
    });
    fireEvent.change(count, { target: { value: "0" } });
    fireEvent.click(submit);
    expect(count).toBeInvalid();

    fireEvent.change(count, { target: { value: "2" } });
    expect(count).not.toBeInvalid();
    expect(form.queryByText(INVALID_COUNT_ERROR)).not.toBeInTheDocument();
    expect(form.queryByText(SUCCESS_MESSAGE)).not.toBeInTheDocument();

    fireEvent.click(submit);

    expect(form.getByText(SUCCESS_MESSAGE)).toBeInTheDocument();
  });

  it("clears the success confirmation when a validated setting changes", () => {
    render(<QuizGenerationForm />);

    const form = getQuizForm();
    const title = form.getByRole("textbox", { name: "Quiz title" });
    fireEvent.change(title, { target: { value: "Biology practice" } });
    fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
      target: { value: "2" },
    });
    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));
    expect(form.getByText(SUCCESS_MESSAGE)).toBeInTheDocument();

    fireEvent.change(title, { target: { value: "Updated biology practice" } });

    expect(form.queryByText(SUCCESS_MESSAGE)).not.toBeInTheDocument();
  });

  it.each([
    { difficulty: "", marks: "", expected: {} },
    {
      difficulty: "easy",
      marks: "2",
      expected: { targetDifficulty: "easy", defaultMarksHundredths: 200 },
    },
    {
      difficulty: "medium",
      marks: "2.5",
      expected: { targetDifficulty: "medium", defaultMarksHundredths: 250 },
    },
    {
      difficulty: "hard",
      marks: "0.01",
      expected: { targetDifficulty: "hard", defaultMarksHundredths: 1 },
    },
    { difficulty: "", marks: "   ", expected: {} },
    {
      difficulty: "hard",
      marks: "90071992547409.91",
      expected: { targetDifficulty: "hard", defaultMarksHundredths: Number.MAX_SAFE_INTEGER },
    },
  ])(
    "passes difficulty $difficulty and marks '$marks' in the validated configuration",
    ({ difficulty, marks, expected }) => {
      const onGenerateMockQuiz = vi.fn();
      render(<QuizGenerationForm onGenerateMockQuiz={onGenerateMockQuiz} />);

      const form = getQuizForm();
      fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
        target: { value: "Biology practice" },
      });
      fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
        target: { value: "1" },
      });
      fireEvent.click(form.getByRole("checkbox", { name: "remember" }));

      fireEvent.change(form.getByRole("combobox", { name: "Target difficulty (optional)" }), {
        target: { value: difficulty },
      });
      fireEvent.change(
        form.getByRole("textbox", { name: "Default marks per question (optional)" }),
        {
          target: { value: marks },
        },
      );

      fireEvent.click(form.getByRole("button", { name: "Validate settings" }));
      expect(form.getByText(SUCCESS_MESSAGE)).toBeInTheDocument();
      fireEvent.click(form.getByRole("button", { name: "Generate mock quiz" }));

      expect(onGenerateMockQuiz).toHaveBeenCalledOnce();
      expect(onGenerateMockQuiz).toHaveBeenCalledWith({
        title: "Biology practice",
        sourceReferences: [{ documentId: "7c1dfad0-3b62-4d89-9d7c-5c82c0886d21" }],
        questionCounts: { mcq: 1 },
        cognitiveLevels: ["remember"],
        ...expected,
      });
    },
  );

  it.each(["0", "-1", "2.555", "abc", "1e3", "90071992547409.92"])(
    "rejects invalid or out-of-range marks %s",
    (value) => {
      const onGenerateMockQuiz = vi.fn();
      render(<QuizGenerationForm onGenerateMockQuiz={onGenerateMockQuiz} />);

      const form = getQuizForm();
      const marks = form.getByRole("textbox", { name: "Default marks per question (optional)" });
      const generate = form.getByRole("button", { name: "Generate mock quiz" });

      fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
        target: { value: "Biology practice" },
      });
      fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
        target: { value: "1" },
      });
      fireEvent.change(marks, { target: { value } });
      fireEvent.click(form.getByRole("button", { name: "Validate settings" }));

      expect(marks).toBeInvalid();
      expect(marks).toHaveAccessibleDescription(/within the supported range/i);
      expect(form.queryByText(SUCCESS_MESSAGE)).not.toBeInTheDocument();
      expect(generate).toBeDisabled();
      fireEvent.click(generate);
      expect(onGenerateMockQuiz).not.toHaveBeenCalled();
    },
  );

  it("rejects aggregate mark overflow and recovers after correction", () => {
    const onGenerateMockQuiz = vi.fn();
    render(<QuizGenerationForm onGenerateMockQuiz={onGenerateMockQuiz} />);

    const form = getQuizForm();
    const marks = form.getByRole("textbox", { name: "Default marks per question (optional)" });
    const submit = form.getByRole("button", { name: "Validate settings" });
    const generate = form.getByRole("button", { name: "Generate mock quiz" });

    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Biology practice" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
      target: { value: "2" },
    });
    fireEvent.change(marks, { target: { value: "90071992547409.91" } });
    fireEvent.click(submit);

    expect(marks).toBeInvalid();
    expect(marks).toHaveAccessibleDescription(
      /aggregate requested quiz marks.*safe integer limit/i,
    );
    expect(generate).toBeDisabled();

    fireEvent.change(marks, { target: { value: "2.5" } });
    expect(marks).not.toBeInvalid();
    expect(generate).toBeDisabled();
    fireEvent.click(submit);
    expect(generate).toBeEnabled();
    fireEvent.click(generate);
    expect(onGenerateMockQuiz).toHaveBeenCalledWith(
      expect.objectContaining({ defaultMarksHundredths: 250 }),
    );
  });

  it.each([
    { role: "combobox", name: "Target difficulty (optional)", value: "medium" },
    { role: "textbox", name: "Default marks per question (optional)", value: "2.5" },
  ])("requires revalidation after editing $name", ({ role, name, value }) => {
    render(<QuizGenerationForm onGenerateMockQuiz={vi.fn()} />);

    const form = getQuizForm();
    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "Biology practice" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
      target: { value: "1" },
    });
    const submit = form.getByRole("button", { name: "Validate settings" });
    const generate = form.getByRole("button", { name: "Generate mock quiz" });

    fireEvent.click(submit);
    expect(generate).toBeEnabled();

    fireEvent.change(form.getByRole(role, { name }), { target: { value } });

    expect(form.queryByText(SUCCESS_MESSAGE)).not.toBeInTheDocument();
    expect(generate).toBeDisabled();

    fireEvent.click(submit);
    expect(generate).toBeEnabled();
  });

  it("keeps the five-question sample review visible after validating settings on the Quiz page", () => {
    render(
      <MemoryRouter initialEntries={["/quiz"]}>
        <QuizPage />
      </MemoryRouter>,
    );

    const form = getQuizForm();
    fireEvent.change(form.getByRole("textbox", { name: "Quiz title" }), {
      target: { value: "A different quiz title" },
    });
    fireEvent.change(form.getByRole("textbox", { name: "Multiple choice" }), {
      target: { value: "1" },
    });
    fireEvent.click(form.getByRole("button", { name: "Validate settings" }));

    expect(form.getByText(SUCCESS_MESSAGE)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Sample Quiz: Introduction to Biology" }),
    ).toBeVisible();
    expect(screen.getByText("Number of questions: 5")).toBeVisible();
    expect(screen.getByText("What is photosynthesis?")).toBeVisible();
    expect(
      screen.getByText("Plants use oxygen to make sugars during photosynthesis."),
    ).toBeVisible();
    expect(screen.getByText("[blank]")).toBeVisible();
    expect(screen.getByText("Why is light needed for photosynthesis?")).toBeVisible();
    expect(screen.getByText("What gas do plants release during photosynthesis?")).toBeVisible();
  });
});
