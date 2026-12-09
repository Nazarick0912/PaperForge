import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { QuizPage } from "../features/quiz/QuizPage";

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
    expect(mock.getByText(/no documents were processed and no AI service was used/i)).toBeVisible();
    expect(
      mock.getByText("Which organelle carries out photosynthesis in plant cells?"),
    ).toBeVisible();
    expect(
      mock.getByText("Which gas supplies the carbon that plants use to build sugars?"),
    ).toBeVisible();
    expect(mock.getByText("Plant cells carry out cellular respiration.")).toBeVisible();

    const correctOption = mock.getByText("Chloroplast", {
      selector: "li",
    });
    expect(within(correctOption).getByText("Correct answer")).toBeVisible();

    expect(
      screen.getByRole("heading", { name: "Sample Quiz: Introduction to Biology" }),
    ).toBeVisible();
    expect(screen.getByText("Number of questions: 5")).toBeVisible();
    expect(screen.getByText("What is photosynthesis?")).toBeVisible();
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
