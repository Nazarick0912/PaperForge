import "../store/isolateTests";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { MemoryRouter, Routes, Route, useLocation } from "react-router";
import { Toaster } from "../ui";
import { QuizEditor } from "./Editor";

function Address() {
  return <output>{useLocation().search}</output>;
}
function open(search = "") {
  render(
    <MemoryRouter initialEntries={["/prototype/quizzes/transport" + search]}>
      <Address />
      <Routes>
        <Route path="/prototype/quizzes/:id" element={<QuizEditor />} />
      </Routes>
      <Toaster />
    </MemoryRouter>,
  );
}
function question(n: number) {
  return within(screen.getByRole("region", { name: "Question " + n }));
}
it("lands on the missing explanation and moves through incomplete questions", () => {
  open("?q=bq16&field=explanation");
  expect(question(9).getByLabelText("Explanation")).toHaveFocus();
  fireEvent.click(screen.getAllByRole("button", { name: "2 incomplete" })[0]!);
  expect(question(10).getByLabelText("Explanation")).toHaveFocus();
  expect(screen.getByText("?q=bq17&field=explanation")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Student preview" }));
  expect(screen.getByText("Question 10 of 10")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Back to editor" }));
  expect(question(10).getByLabelText("Explanation")).toHaveFocus();
});
it("moves, appends and removes choices from the keyboard", async () => {
  open();
  const q = question(1);
  const choice = (name: string) => q.getByLabelText("Choice " + name);
  fireEvent.keyDown(choice("A"), { key: "Enter" });
  await waitFor(() => expect(choice("B")).toHaveFocus());
  fireEvent.keyDown(choice("D"), { key: "Enter" });
  await waitFor(() => expect(choice("E")).toHaveFocus());
  fireEvent.keyDown(choice("E"), { key: "Backspace" });
  await waitFor(() => expect(choice("D")).toHaveFocus());
  expect(q.queryByLabelText("Choice E")).toBeNull();
});
it("undoes a removal without losing a subsequent edit", () => {
  open();
  fireEvent.click(question(1).getByRole("button", { name: "Question actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  fireEvent.change(screen.getByLabelText("Document title"), { target: { value: "Updated quiz" } });
  fireEvent.click(
    within(screen.getByText("Question removed").parentElement!).getByRole("button", {
      name: "Undo",
    }),
  );
  expect(question(1).getByLabelText("Choice A")).toHaveTextContent("Fatty acid tails");
  expect(screen.getByLabelText("Document title")).toHaveValue("Updated quiz");
});

it("ignores editor undo and redo on the last student question", () => {
  open();
  fireEvent.click(question(10).getByRole("button", { name: "Question actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  fireEvent.click(screen.getByRole("button", { name: "Student preview" }));
  fireEvent.click(screen.getByText("10"));
  for (const key of ["y", "z"]) {
    expect(fireEvent.keyDown(window, { key, ctrlKey: true })).toBe(true);
    expect(screen.getByText("Question 10 of 10")).toBeVisible();
  }
});
