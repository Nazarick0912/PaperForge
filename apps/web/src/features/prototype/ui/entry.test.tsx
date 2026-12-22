import "../store/isolateTests";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import { expect, it, vi } from "vitest";
import PrototypeApp from "../PrototypeApp";
import { seedDocs, seedSources, draftOutline } from "../data";
import { openingActivity } from "../slides/deck";
import { SlideView } from "../slides/SlideView";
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
it("restores an edited outline, adds a missing topic and protects reordered titles", () => {
  const reload = open("slides/new?source=graphs");
  click("Draft 8 slides");
  const missing = (field("Title 2") as HTMLInputElement).value;
  click("Remove slide 2");
  click("Add slide");
  expect(field("Title 8")).toHaveValue(missing);
  fill("Title 1", "My opener");
  click("Move slide 1 down");
  const first = (field("Title 1") as HTMLInputElement).value;
  reload();
  expect(field("Title 2")).toHaveValue("My opener");
  click("Back to deck settings");
  fill("Title", "New deck name");
  click("Review outline");
  expect(field("Title 1")).toHaveValue(first);
  expect(field("Title 2")).toHaveValue("My opener");
});
it("changes the teaching activity for each audience without rewriting any slide text", () => {
  const source = seedSources.find((s) => s.id === "graphs")!;
  const slides = draftOutline([source], 5, "Concise");
  const notes = [
    "First-year undergraduates",
    "Second-year undergraduates",
    "Final-year undergraduates",
    "Postgraduates",
    "General audience",
  ].map((audience) => {
    const revised = openingActivity(slides, audience, [source]);
    expect(revised[0]!.notes).toContain(slides[0]!.notes);
    expect([{ ...revised[0], notes: slides[0]!.notes }, ...revised.slice(1)]).toEqual(slides);
    return revised[0]!.notes;
  });
  expect(new Set(notes).size).toBe(5);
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
it("returns to the same slide and notes, and respects an explicit exit", () => {
  // jsdom omits the native modal methods.
  const prototype = HTMLDialogElement.prototype;
  const { showModal, close } = prototype;
  prototype.showModal = function () {
    this.open = true;
  };
  prototype.close = function () {
    this.open = false;
  };
  try {
    const reload = open("slides/campus");
    click("Present");
    click("Next");
    click("Notes");
    reload();
    const dialog = within(screen.getByRole("dialog", { name: "Presentation" }));
    expect(dialog.getByText("2 / 10")).toBeInTheDocument();
    expect(dialog.getByText("Hide notes")).toBeInTheDocument();
    click("Exit presentation");
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    Object.assign(prototype, { showModal, close });
  }
});
it.each(["exams", "slides"])("restores a %s search", (kind) => {
  const reload = open(kind);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "CSC" } });
  reload();
  expect(screen.getByRole("searchbox")).toHaveValue("CSC");
});
it("keeps a currency amount together on the slide", () => {
  const { container } = render(
    <SlideView
      deck={{ themeId: "chalk", courseCode: "ECO" }}
      number={1}
      slide={{
        id: "a",
        title: "Costs",
        layout: "bullets",
        bullets: ["At RM 35 for a two-way link."],
        notes: "",
      }}
    />,
  );
  expect(container.querySelector(".ed-text-group")).toHaveTextContent("RM 35");
  expect(container.querySelectorAll(".ed-text-group")[1]).toHaveTextContent("two-way");
});

it("restores the page title on unmount", () => {
  const title = document.title;
  const view = open("slides/campus")();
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

it.each(["midterm", "directions"])(
  "links a pending rewrite to its original in %s and restores readiness",
  (id) => {
    const doc = seedDocs.find((d) => d.id === id)!;
    const item =
      doc.kind === "exam"
        ? doc.sections[0]!.questions[0]!
        : doc.kind === "quiz"
          ? doc.questions[0]!
          : doc.slides[1]!;
    const name = doc.kind === "slides" ? "Slide 2" : "Question 1";
    const text = name + " has a rewrite waiting.";
    const link = text + " This shows the original.";
    setReview(id, item.id, { seen: [], pending: { item, label: "Reworded" } });
    const current = () => currentDoc(getWorkspace(), id)!;
    expect(current().status).toBe("draft");
    expect(outstanding(current())).toEqual([{ itemId: item.id, field: "rewrite", text }]);
    open({ exam: "exams", quiz: "quizzes", slides: "slides" }[doc.kind] + "/" + id);
    click("Draft");
    expect(screen.getByRole("menuitem", { name: text })).toBeVisible();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    click("Export");
    fireEvent.click(screen.getByRole("link", { name: link }));
    if (doc.kind === "exam") fireEvent.click(screen.getByRole("radio", { name: "Print preview" }));
    else click("Present");
    fireEvent.click(screen.getByRole("link", { name: link }));
    click("Revert");
    expect(current().status).toBe("ready");
  },
);

it.each([false, true])(
  "releases only presenter-owned fullscreen on unmount (pre-existing %s)",
  async (preexisting) => {
    const dialog = HTMLDialogElement.prototype;
    const original = { showModal: dialog.showModal, close: dialog.close };
    dialog.showModal = function () {
      this.open = true;
    };
    dialog.close = function () {
      this.open = false;
    };
    const root = document.documentElement;
    const exit = vi.fn(async () => {});
    const request = vi.fn(async () => {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: root });
    });
    Object.defineProperties(document, {
      fullscreenEnabled: { configurable: true, value: true },
      fullscreenElement: { configurable: true, value: preexisting ? root : null },
      exitFullscreen: { configurable: true, value: exit },
    });
    Object.defineProperty(root, "requestFullscreen", { configurable: true, value: request });
    try {
      const view = open("slides/campus")();
      click("Present");
      expect(request).toHaveBeenCalledTimes(preexisting ? 0 : 1);
      expect(fireEvent.keyDown(window, { key: "y", ctrlKey: true })).toBe(true);
      view.unmount();
      await Promise.resolve();
      expect(exit).toHaveBeenCalledTimes(preexisting ? 0 : 1);
    } finally {
      Object.assign(dialog, original);
      for (const key of ["fullscreenEnabled", "fullscreenElement", "exitFullscreen"])
        Reflect.deleteProperty(document, key);
      Reflect.deleteProperty(root, "requestFullscreen");
    }
  },
);
