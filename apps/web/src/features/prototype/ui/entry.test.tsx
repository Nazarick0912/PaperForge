import "../store/isolateTests";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import { expect, it } from "vitest";
import PrototypeApp from "../PrototypeApp";
import { seedDocs } from "../data";
import { validView } from "./viewState";
import { currentDoc, getWorkspace, outstanding } from "../store";
import { setReview } from "../store/workspace";

function open(path: string, key = crypto.randomUUID()) {
  const url = new URL("/prototype/" + path, "https://example.org");
  const mount = () =>
    render(
      <MemoryRouter initialEntries={[{ pathname: url.pathname, search: url.search, key }]}>
        <Routes>
          <Route path="/prototype/*" element={<PrototypeApp />} />
        </Routes>
      </MemoryRouter>,
    );
  const view = mount();
  return () => {
    view.unmount();
    return mount();
  };
}
const field = (name: string) => screen.getByLabelText(name);
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
it("restores the allocated marks and avoids duplicate names after removing section A", () => {
  const reload = open("exams/new?source=graphs");
  click("Remove section 1");
  click("Add section");
  fireEvent.click(screen.getByRole("menuitem", { name: "Structured questions" }));
  expect(field("Section 2 name")).not.toHaveValue(
    (field("Section 1 name") as HTMLInputElement).value,
  );
  fill("Total marks", "71");
  click("Even out marks");
  reload();
  expect(field("Total marks")).toHaveValue(71);
  expect(screen.getByText("71 of 71 marks")).toBeVisible();
});
it("returns to the chosen print version and zoom", () => {
  const reload = open("exams/final?view=preview");
  fireEvent.click(screen.getByRole("radio", { name: "Marking scheme" }));
  fill("Zoom", "page");
  reload();
  expect(field("Zoom")).toHaveValue("page");
  fireEvent.click(screen.getByRole("radio", { name: "Edit" }));
  fireEvent.click(screen.getByRole("radio", { name: "Print preview" }));
  expect(field("Zoom")).toHaveValue("page");
  expect(screen.getByRole("radio", { name: "Marking scheme" })).toBeChecked();
});
it("restores exam search", () => {
  const reload = open("exams");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "CSC" } });
  reload();
  expect(screen.getByRole("searchbox")).toHaveValue("CSC");
});
it("restores the page title on unmount", () => {
  const title = document.title;
  const view = open("exams/final")();
  expect(document.title).toContain("PaperForge");
  view.unmount();
  expect(document.title).toBe(title);
});

it("falls back for null composer ids and malformed nested view state", () => {
  const reload = open("exams/new?source=graphs");
  const key = Object.keys(sessionStorage).find((k) => k.endsWith(":ids"))!;
  sessionStorage.setItem(key, "null");
  reload();
  expect(sessionStorage.getItem(key)).toBe('["graphs"]');
  expect(
    validView(
      "outline",
      [{ id: "1", layout: "diagram", title: "x", notes: "", points: [null] }],
      undefined,
    ),
  ).toBe(false);
  expect(validView("customCounts", {}, undefined)).toBe(false);
  expect(validView("editedRows", [null], undefined)).toBe(false);
  expect(validView("filters", { kind: "all", query: 5 }, {})).toBe(false);
  expect(validView("presenting", { slide: 1, notes: false }, undefined)).toBe(false);
  expect(validView("scroll", { top: 5, left: null }, null)).toBe(false);
});

it("links a pending exam rewrite to its original and restores readiness", () => {
  const doc = seedDocs.find((doc) => doc.id === "midterm");
  if (doc?.kind !== "exam") throw new Error("The exam fixture is missing.");
  const item = doc.sections[0]!.questions[0]!;
  const text = "Question 1 has a rewrite waiting.";
  const link = text + " This shows the original.";
  setReview(doc.id, item.id, { seen: [], pending: { item, label: "Reworded" } });
  const current = () => currentDoc(getWorkspace(), doc.id)!;
  expect(current().status).toBe("draft");
  expect(outstanding(current())).toEqual([{ itemId: item.id, field: "rewrite", text }]);
  open("exams/" + doc.id);
  click("Draft");
  expect(screen.getByRole("menuitem", { name: text })).toBeVisible();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  click("Export");
  fireEvent.click(screen.getByRole("link", { name: link }));
  fireEvent.click(screen.getByRole("radio", { name: "Print preview" }));
  fireEvent.click(screen.getByRole("link", { name: link }));
  click("Revert");
  expect(current().status).toBe("ready");
});
