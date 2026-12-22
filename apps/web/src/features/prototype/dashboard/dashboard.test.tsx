import "../store/isolateTests";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it } from "vitest";
import { seedDocs, seedSources } from "../data";
import { Toaster } from "../ui";
import { currentDocs } from "../store";
import { needsAttention } from "./selectors";
import { DashboardPage } from "./index";

it("links each issue to the responsible paper, quiz or source", () => {
  const issues = needsAttention(seedDocs, seedSources);
  expect(issues.map((item) => [item.to, item.note])).toEqual([
    ["/prototype/exams/final?field=marks", "12 marks short of 100"],
    ["/prototype/quizzes/transport?q=bq16&field=explanation", "2 questions have no explanation"],
    ["/prototype/sources?open=trees&review=1", expect.stringContaining("Page 11")],
  ]);
});
it("reflects edited marks and explanations and drops resolved or deleted issues", () => {
  const docs = structuredClone(seedDocs);
  const exam = docs.filter((d) => d.kind === "exam").find((d) => d.id === "final")!;
  const quiz = docs.find((d) => d.kind === "quiz")!;
  exam.targetMarks = 87;
  for (const q of quiz.questions) q.explanation ||= "Reviewed.";
  const current = currentDocs({
    docs: seedDocs,
    sources: [],
    workingCopies: { [exam.id]: exam, [quiz.id]: quiz },
  });
  expect(needsAttention(current, [])).toEqual([
    {
      title: exam.title,
      to: "/prototype/exams/final?field=marks",
      note: "1 mark over 87",
      courseCode: exam.courseCode,
    },
  ]);
  exam.targetMarks = 88;
  expect(needsAttention(current, [])).toEqual([]);
  expect(needsAttention([], [])).toEqual([]);
});
it("filters drafts across studios from the workspace links and by title and type", async () => {
  render(
    <MemoryRouter initialEntries={["/prototype"]}>
      <DashboardPage />
    </MemoryRouter>,
  );
  const list = within(screen.getByRole("heading", { name: "Recent drafts" }).closest("section")!);
  fireEvent.click(screen.getByRole("link", { name: /^Ready to export\s*6$/ }));
  await waitFor(() => expect(list.getAllByRole("listitem")).toHaveLength(6));
  fireEvent.click(list.getByRole("radio", { name: /Quizzes/ }));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  fireEvent.change(list.getByRole("searchbox"), { target: { value: "ECO 1101" } });
  expect(list.getByRole("link").getAttribute("href")).toBe("/prototype/quizzes/demand");
  fireEvent.click(screen.getByRole("link", { name: /Drafts in progress/ }));
  await waitFor(() =>
    expect(list.getAllByRole("listitem")).toHaveLength(
      seedDocs.filter((d) => d.status === "draft").length,
    ),
  );
});

it("orders deadlines before severity without changing recent draft order", () => {
  const exam = seedDocs.find((doc) => doc.kind === "exam" && doc.id === "final")!;
  const quiz = seedDocs.find((doc) => doc.kind === "quiz")!;
  const earlier = { ...quiz, dueOn: "2026-12-24" };
  const later = { ...exam, dueOn: "2026-12-25" };
  expect(needsAttention([later, earlier], [])[0]?.title).toBe(quiz.title);
  expect(needsAttention([earlier, { ...later, dueOn: earlier.dueOn }], [])[0]?.title).toBe(
    exam.title,
  );
});

it("keeps a duplicate in the list until Open is selected", () => {
  render(
    <MemoryRouter initialEntries={["/prototype"]}>
      <Routes>
        <Route path="/prototype" element={<DashboardPage />} />
        <Route path="/prototype/exams/:id" element={<p>Editing copy</p>} />
      </Routes>
      <Toaster />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Actions for Final examination" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(screen.getByText("Copy created")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Actions for Copy of Final examination" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(screen.getByText("Editing copy")).toBeVisible();
});
