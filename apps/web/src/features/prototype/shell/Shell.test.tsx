import "../store/isolateTests";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { expect, it } from "vitest";
import { Shell } from "./Shell";

function Path() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}
function show() {
  render(
    <MemoryRouter initialEntries={["/prototype"]}>
      <Shell>
        <Path />
      </Shell>
    </MemoryRouter>,
  );
}
it("navigates between studios and supports keyboard creation shortcuts", () => {
  show();
  expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(screen.getByRole("link", { name: "Quizzes" }));
  expect(screen.getByRole("status")).toHaveTextContent("/prototype/quizzes");
  const trigger = screen.getByRole("button", { name: "New" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const first = screen.getByRole("menuitem", { name: "Exam" });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: "ArrowUp" });
  const last = screen.getByRole("menuitem", { name: "Upload source" });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: "Escape" });
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: "Slide deck" }));
  expect(screen.getByRole("status")).toHaveTextContent("/prototype/slides/new");
  expect(document.title).toBe("New slide deck · PaperForge");
});
it("presents educator-facing navigation and status without technical jargon", () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: /Dr Aina/ }));
  expect(screen.getAllByText("Working normally")).toHaveLength(3);
  expect(
    document.querySelector("aside")?.textContent + String(screen.getByRole("dialog").textContent),
  ).not.toMatch(
    /prototype|mock|demo|sample data|simulated|offline|deterministic|module [1-4]|foundation|CAT304|rubric attribution|UUID|schema|JSON|backend|provider|Gemini|OpenAI|Back to Dashboard/i,
  );
});
