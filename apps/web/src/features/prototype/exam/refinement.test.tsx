import "../store/isolateTests";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { osFinal, forensicsTest } from "../data/papers";
import { seedSources } from "../data";
import { Toaster } from "../ui/Workflow";
import { setReview, getWorkspace } from "../store/workspace";
import { summary } from "./FormatPanel";
import { nextSectionTitle } from "./Sections";
import { outstanding, questionMarks, setWorkingCopy } from "../store";
import { isEdited } from "../store/authored";
import type { ExamPaper } from "../types";
import { copyQuestion, rewrite, rewrites } from "./generation";
import { ExamEditor } from "./Editor";
import { Question } from "./Paper";
import { duration, pageWords } from "./words";
import { addChild, toggleShared, tree, walk } from "./tree";
import { objectivePool } from "./objectives";
import { moodleXML } from "./moodle";

function open(doc: ExamPaper, query = "") {
  setWorkingCopy(doc);
  return render(
    <MemoryRouter initialEntries={["/prototype/exams/" + doc.id + query]}>
      <Routes>
        <Route path="/prototype/exams/:id" element={<ExamEditor />} />
      </Routes>
    </MemoryRouter>,
  );
}
const first = osFinal.sections[0]!.questions[0]!;
const mcq = forensicsTest.sections[1]!.questions[0]!;
it("prints a bilingual cover, continuation numbers and no header on the cover", async ({
  onTestFinished,
}) => {
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 0, 660, 30));
  onTestFinished(() => bounds.mockRestore());
  const doc = structuredClone(forensicsTest);
  doc.format.confidential = true;
  const { container } = open(doc, "?view=preview");
  await waitFor(() => expect(container.querySelectorAll(".ex-sheet")).toHaveLength(2));
  const [cover, page] = Array.from(container.querySelectorAll(".ex-sheet"));
  expect(cover!.querySelector(".ex-running")).toBeNull();
  expect(cover).toHaveTextContent("TWO (2) pages");
  expect(cover).toHaveTextContent("DUA (2) muka surat");
  expect(cover).toHaveTextContent("(Forensik Digital)");
  expect(cover!.querySelector("footer")).toHaveTextContent("...2/-SULIT");
  expect(page!.querySelector(".ex-running")).toHaveTextContent("SULIT- 2 -CDS523");
  expect(page!.querySelector("footer")!.textContent).toBe("SULIT");
  expect(page).toHaveTextContent("- oooOooo -");
  fireEvent.click(screen.getByRole("button", { name: "Paper format" }));
  fireEvent.click(screen.getByLabelText("SULIT on every page"));
  await waitFor(() => expect(container.querySelectorAll(".ex-sheet")).toHaveLength(2));
  expect(container.querySelector(".ex-spread")).not.toHaveTextContent("SULIT");
  fireEvent.click(screen.getByRole("radio", { name: "Marking scheme" }));
  await waitFor(() =>
    expect(container.querySelectorAll(".ex-sheet footer .text-ed-redink")).toHaveLength(2),
  );
  expect(container.querySelector(".ex-spread .ex-notice")).toBeNull();
});
it("formats number words, singular and compound durations", () => {
  expect([1, 11, 12, 20, 21, 99].map((n) => pageWords(n, true))).toEqual([
    "SATU",
    "SEBELAS",
    "DUA BELAS",
    "DUA PULUH",
    "DUA PULUH SATU",
    "SEMBILAN PULUH SEMBILAN",
  ]);
  expect(pageWords(48)).toBe("FORTY-EIGHT");
  expect(duration(70)).toBe("1 hour 10 minutes");
  expect(duration(45, true)).toBe("45 minit");
});
it("retains work and totals when converting to sub-parts and toggling a shared score", () => {
  const q = copyQuestion(first);
  const p = q.parts[2]!.subparts![0]!;
  const part = { ...p, subparts: [] as typeof q.parts, marks: 2 };
  addChild(part, part.subparts);
  expect(part.subparts[0]).toMatchObject({ stem: p.stem, marking: p.marking, marks: 2 });
  toggleShared(part);
  expect(part.marks).toBe(4);
  expect(part.subparts.map((t) => t.marks)).toEqual([0, 0]);
  toggleShared(part);
  expect(part.subparts.reduce((n, p) => n + p.marks, 0)).toBe(4);
  expect(questionMarks(q)).toBe(25);
  const old = new Set(
    walk(tree(first)).flatMap((b) => [b.node.id, ...b.node.marking.map((m) => m.id)]),
  );
  for (const { node } of walk(tree(q)))
    for (const item of [node, ...node.marking]) expect(old.has(item.id)).toBe(false);
  expect(rewrite(q, "Make it harder", "", seedSources, [q])).toBe(q);
});
it("uses the target denominator and the selected blank space only on structured leaves", () => {
  const q = { ...copyQuestion(mcq), objective: undefined, marks: 1, answerLines: 5 };
  const props = { q, n: 1, scheme: false, format: osFinal.format, total: 77 };
  const { container, rerender } = render(<Question {...props} />);
  expect(container.querySelector(".ex-marks")).toHaveTextContent("(1/77)");
  expect(container.querySelector(".ex-space")).toBeNull();
  for (const [space, height] of [
    ["compact", "2.5lh"],
    ["medium", "5lh"],
    ["generous", "8lh"],
  ] as const) {
    rerender(
      <Question {...props} space={space} format={{ ...props.format, markStyle: "marks" }} />,
    );
    expect(container.querySelector(".ex-marks")).toHaveTextContent("(1 mark)");
    expect(container.querySelector<HTMLElement>(".ex-space")!.style.height).toBe(height);
  }
  rerender(
    <Question
      {...props}
      scheme
      space="generous"
      format={{ ...props.format, markStyle: "brackets" }}
    />,
  );
  expect(container.querySelector(".ex-marks")).toHaveTextContent("[1]");
  expect(container.querySelector(".ex-space")).toBeNull();
  rerender(<Question {...props} q={mcq} space="generous" />);
  expect(container.querySelector(".ex-space,.ex-correct,.ex-marking,[data-break]")).toBeNull();
});
it("changes table dimensions and kind, retaining solutions through Undo and hiding them in student mode", () => {
  const { container } = open(osFinal);
  const table = () =>
    container.querySelector<HTMLElement>(".ex-live .ex-table[data-blank=true]") ??
    container.querySelectorAll<HTMLElement>(".ex-live .ex-table")[1]!;
  const click = (name: string) => fireEvent.click(within(table()).getByLabelText(name));
  const rows = () => table()!.querySelectorAll<HTMLTableRowElement>("tbody tr");
  const columns = () => table()!.querySelectorAll("th");
  expect(rows()).toHaveLength(5);
  expect(columns()).toHaveLength(5);
  expect(rows()[0]!.cells[1]).toBeEmptyDOMElement();
  click("Add row");
  click("Add column");
  expect(rows()).toHaveLength(6);
  expect(columns()).toHaveLength(6);
  click("Remove row");
  click("Remove column");
  expect(rows()).toHaveLength(5);
  expect(columns()).toHaveLength(5);
  for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  fireEvent.click(within(table()).getByText("Show marking scheme to enter answers"));
  const answer = rows()[0]!.cells[1]!.querySelector("[contenteditable=true]")!;
  answer.textContent = "private solution";
  fireEvent.input(answer);
  fireEvent.click(within(table()).getByText("Data table"));
  expect(table()).toHaveTextContent("private solution");
  fireEvent.click(within(table()).getByText("Answer table"));
  fireEvent.click(screen.getByLabelText("Marking scheme"));
  expect(container).not.toHaveTextContent("private solution");
  fireEvent.click(screen.getByLabelText("Marking scheme"));
  expect(table()).toHaveTextContent("private solution");
});
it("finds missing answers and translations, opens the scheme and focuses the exact blank solution", () => {
  const doc = structuredClone(osFinal);
  doc.format.bilingual = true;
  doc.instructions[0]!.malay = "";
  const q = doc.sections[0]!.questions[1]!;
  const t = q.parts[0]!.tables!.find((t) => t.kind === "answer")!;
  t.rows[1]![2] = "";
  const field = "marking-cell-" + t.id + "-1-2";
  expect(outstanding(doc).map((i) => i.field)).toEqual(["malay-0", field]);
  open(doc, "?q=" + q.id + "&field=" + field);
  expect(screen.getByLabelText("Marking scheme")).toBeChecked();
  expect(document.activeElement?.closest("[data-field]")?.getAttribute("data-field")).toBe(field);
});
it("edits choices and surfaces duplicate, empty and unkeyed options with restarted labels", () => {
  const doc = structuredClone(forensicsTest);
  const obj = doc.sections[1]!.questions[0]!.objective!;
  obj.choices[1]!.text = obj.choices[0]!.text;
  obj.choices[2]!.text = "";
  obj.correctId = "";
  expect(outstanding(doc).map((i) => i.field)).toEqual(["option-1", "option-2", "marking-correct"]);
  const { container } = open(doc);
  expect(container.querySelector(".ex-live .ex-correct")).toBeNull();
  fireEvent.click(screen.getByLabelText("Marking scheme"));
  const radio = screen.getByRole("radio", { name: "Mark Question 1 option b correct" });
  fireEvent.click(radio);
  expect(radio).toBeChecked();
  expect(radio).toHaveAttribute("type", "radio");
  expect(screen.getByLabelText("Mark Question 1 option a correct")).toHaveAttribute(
    "name",
    radio.getAttribute("name"),
  );
  fireEvent.keyDown(screen.getByLabelText("Question 1 option d"), { key: "Enter" });
  fireEvent.keyDown(screen.getByLabelText("Question 1 option e"), { key: "Backspace" });
  expect(screen.queryByLabelText("Question 1 option e")).toBeNull();
});
it("exports MCQs with abc labels, correct fractions and nested essays with private solutions", () => {
  const parse = (doc: ExamPaper) =>
    new DOMParser().parseFromString(moodleXML(doc), "application/xml");
  const xml = parse(forensicsTest);
  const multi = xml.querySelector('question[type="multichoice"]')!;
  expect(multi.querySelector("answernumbering")?.textContent).toBe("abc");
  expect(multi.querySelectorAll('[fraction="100"]')).toHaveLength(1);
  expect(multi.querySelectorAll('[fraction="0"]')).toHaveLength(3);
  const exam = structuredClone(osFinal);
  exam.sections[0]!.questions[1]!.parts[0]!.tables!.find((t) => t.kind === "answer")!.rows[0]![1] =
    "private";
  const essays = parse(exam);
  expect(essays.querySelector("questiontext text")!.textContent).toContain("(i)");
  const second = essays.querySelectorAll("question")[1]!;
  expect(second.querySelector("questiontext text")!.textContent).not.toContain("private");
  expect(second.querySelector("graderinfo text")!.textContent).toContain("private");
  expect(essays.querySelector("graderinfo text")!.textContent).toContain("(a)(i)");
  expect(essays.querySelector("graderinfo text")!.textContent).toContain("(b)(ii)");
});
it("rewrites source MCQs without losing the correct letter or editing the original", () => {
  const sources = seedSources.filter((s) => s.id === "graphs");
  const q = objectivePool(sources, 1)[0]!;
  expect(isEdited(copyQuestion(q))).toBe(false);
  for (const mode of rewrites) {
    const next = rewrite(q, mode, "", sources, [q]);
    expect(next.stem, mode).not.toBe(q.stem);
    expect(next.objective!.choices.some((c) => c.id === next.objective!.correctId)).toBe(true);
    expect(next.id).toBe(q.id);
  }
});

function undoNotice() {
  fireEvent.click(screen.getByText("Undo", { selector: ".ed-toaster button" }));
}
function editText(field: HTMLElement, value: string) {
  field.textContent = value;
  fireEvent.input(field);
}
it("keeps solutions private when the label column is removed and restores it only once", () => {
  const doc = structuredClone(osFinal);
  const answers = doc.sections[0]!.questions[1]!.parts[0]!.tables![1]!;
  answers.rows[0]![1] = "private solution";
  const { container } = open(doc);
  render(<Toaster />);
  const table = container.querySelector<HTMLElement>(".ex-live .ex-table[data-blank=true]")!;
  fireEvent.click(within(table).getByLabelText("Remove column"));
  expect(table.querySelectorAll("th")).toHaveLength(4);
  expect(table).not.toHaveTextContent("private solution");
  expect(within(table).getByLabelText("Print first column")).not.toBeChecked();
  const xml = new DOMParser().parseFromString(
    moodleXML(getWorkspace().workingCopies[doc.id] as ExamPaper),
    "application/xml",
  );
  const essay = xml.querySelectorAll("question")[1]!;
  expect(essay.querySelector("questiontext")!.textContent).not.toContain("private solution");
  expect(essay.querySelector("graderinfo")!.textContent).toContain("private solution");
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  undoNotice();
  expect(table.querySelectorAll("th")).toHaveLength(5);
  expect(table.querySelector("th")).toHaveTextContent("Process");
  expect(table).not.toHaveTextContent("private solution");
});
it.each([
  ["given", "Row removed", "Column removed"],
  ["given", "Column removed", "Row removed"],
  ["answer", "Row removed", "Column removed"],
  ["answer", "Column removed", "Row removed"],
] as const)("restores every %s table cell when Undo starts with %s", (kind, first, second) => {
  const original = osFinal.sections[0]!.questions[1]!.parts[0]!.tables!.find(
    (t) => t.kind === kind,
  )!;
  const { container } = open(osFinal);
  render(<Toaster />);
  if (kind === "answer") fireEvent.click(screen.getByLabelText("Marking scheme"));
  const table = within(container.querySelector<HTMLElement>("#ex-table-" + original.id)!);

  fireEvent.focus(table.getByLabelText(/ row 1 column 1$/));
  fireEvent.click(table.getByLabelText("Remove row"));
  fireEvent.focus(table.getByLabelText(/ table column 3$/));
  fireEvent.click(table.getByLabelText("Remove column"));

  for (const message of [first, second]) {
    const notice = screen.getByText(message).closest<HTMLElement>('[role="status"]')!;
    fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  }

  expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(
    original.columns,
  );
  const rows = table.getAllByRole("row").slice(1);
  expect(
    rows.map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ),
  ).toEqual(original.rows);
});
it("merges removed rows and columns into the current pending rewrite without reverting typing", () => {
  const doc = structuredClone(osFinal);
  const q = doc.sections[0]!.questions[1]!;
  setReview(doc.id, q.id, { seen: [], pending: { label: "Reword", item: q } });
  const { container } = open(doc);
  render(<Toaster />);
  const table = container.querySelector<HTMLElement>(".ex-live .ex-table")!;
  const click = (label: string) => fireEvent.click(within(table).getByLabelText(label));
  const stem = screen.getByLabelText("Question 2 part a");
  click("Remove column");
  editText(stem, "Keep this wording.");
  click("Add row");
  undoNotice();
  expect(stem).toHaveTextContent("Keep this wording.");
  expect(table.querySelectorAll("th")).toHaveLength(3);
  expect(table.querySelector("th")).toHaveTextContent("Process");
  expect(table.querySelectorAll("tbody tr")).toHaveLength(6);
  click("Remove row");
  click("Add column");
  undoNotice();
  expect(table.querySelectorAll("tbody tr")).toHaveLength(6);
  expect(table.querySelectorAll("tbody tr:first-child td")).toHaveLength(4);
  expect(table.querySelector("td")).toHaveTextContent("P1");
  click("Remove table");
  editText(stem, "Still here.");
  undoNotice();
  expect(stem).toHaveTextContent("Still here.");
  const item = getWorkspace().reviews![doc.id]![q.id]!.pending!.item as typeof q;
  expect(item.parts[0]!.tables!.map((t) => t.kind)).toEqual(["given", "answer"]);
});
it.each(["Keep", "Revert"])("only restores into an accepted proposal after %s", (action) => {
  const doc = structuredClone(osFinal);
  const q = doc.sections[0]!.questions[1]!;
  const proposal = structuredClone(q);
  proposal.parts[0]!.tables![0]!.columns.push("Proposal only");
  proposal.parts[0]!.tables![0]!.rows.forEach((r) => r.push(""));
  setReview(doc.id, q.id, { seen: [], pending: { label: "Reword", item: proposal } });
  const { container } = open(doc);
  render(<Toaster />);
  const table = container.querySelector<HTMLElement>(".ex-live .ex-table")!;
  fireEvent.click(within(table).getByLabelText("Remove column"));
  fireEvent.click(screen.getByRole("button", { name: action }));
  editText(screen.getByLabelText("Question 2 part a"), "After the decision");
  undoNotice();
  expect(screen.getByLabelText("Question 2 part a")).toHaveTextContent("After the decision");
  expect(table.querySelectorAll("th")).toHaveLength(action === "Keep" ? 4 : 3);
  expect(table.querySelector("th")).toHaveTextContent("Process");
  expect(getWorkspace().reviews![doc.id]![q.id]!.pending).toBeUndefined();
});
it("does not duplicate an instruction after keyboard Undo, even when its wording changes", () => {
  const doc = structuredClone(osFinal);
  doc.instructions = [
    { text: "Repeat", malay: "" },
    { text: "Repeat", malay: "" },
  ];
  open(doc);
  render(<Toaster />);
  fireEvent.click(screen.getByLabelText("Remove instruction 1"));
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  editText(screen.getByLabelText("Instruction 1"), "New words");
  undoNotice();
  expect(screen.queryByLabelText("Instruction 3")).toBeNull();
  expect(screen.getByLabelText("Instruction 1")).toHaveTextContent("New words");
  fireEvent.click(screen.getByLabelText("Remove instruction 1"));
  editText(screen.getByLabelText("Instruction 1"), "Later words");
  undoNotice();
  expect(screen.getByLabelText("Instruction 1")).toHaveTextContent("New words");
  expect(screen.getByLabelText("Instruction 2")).toHaveTextContent("Later words");
});
it("reserves a mark for every sub-part and leaves an insufficient total shared", () => {
  const part = copyQuestion(osFinal.sections[0]!.questions[1]!).parts[1]!;
  addChild(part, (part.subparts ??= []));
  toggleShared(part);
  expect(part.marks).toBe(7);
  toggleShared(part);
  expect(part.subparts!.map((p) => p.marks)).toEqual([6, 1]);
  toggleShared(part);
  part.marks = 1;
  expect(toggleShared(part)).toBe(false);
  expect(part).toMatchObject({ sharedMarks: true, marks: 1 });
});
it("links zero marks to the scored field and ignores shared children", () => {
  const doc = structuredClone(osFinal);
  const q = doc.sections[0]!.questions[0]!;
  const leaf = q.parts[1]!.subparts![0]!;
  leaf.marks = 0;
  const issues = outstanding(doc).filter((i) => i.field?.startsWith("score-"));
  expect(issues).toEqual([
    { itemId: q.id, field: "score-" + leaf.id, text: "Question 1 (b)(i) needs at least 1 mark" },
  ]);
  open(doc, "?q=" + q.id + "&field=" + issues[0]!.field);
  expect(screen.getByLabelText("Question 1 part b sub-part i marks")).toHaveFocus();
});
it("blocks Moodle alone until each objective question has exactly one correct choice", () => {
  const doc = structuredClone(forensicsTest);
  const obj = doc.sections[1]!.questions[0]!.objective!;
  obj.choices[0]!.id = obj.correctId;
  expect(() => moodleXML(doc)).toThrow(/one correct answer/);
  obj.correctId = "";
  expect(() => moodleXML(doc)).toThrow(/one correct answer/);
  open(doc);
  fireEvent.click(screen.getByLabelText("Export"));
  expect(screen.getByRole("radio", { name: /Moodle XML.*one correct answer/ })).toBeDisabled();
  expect(screen.getByRole("radio", { name: /Question paper PDF/ })).toBeEnabled();
});
it("blocks Moodle after Undo restores a selected correct option with empty text", () => {
  open(forensicsTest);
  render(<Toaster />);
  fireEvent.click(screen.getByLabelText("Marking scheme"));
  const option = screen.getByLabelText("Question 1 option c");
  editText(option, "");
  fireEvent.keyDown(option, { key: "Backspace" });
  expect(screen.queryByRole("radio", { name: "Mark Question 1 option d correct" })).toBeNull();
  undoNotice();

  expect(screen.getByRole("radio", { name: "Mark Question 1 option c correct" })).toBeChecked();
  const doc = getWorkspace().workingCopies[forensicsTest.id] as ExamPaper;
  expect(() => moodleXML(doc)).toThrow(/one correct answer/);
  const whitespace = structuredClone(forensicsTest);
  whitespace.sections[1]!.questions[0]!.objective!.choices[2]!.text = " 	 ";
  expect(() => moodleXML(whitespace)).toThrow(/one correct answer/);
  fireEvent.click(screen.getByLabelText("Export"));
  expect(screen.getByRole("radio", { name: /Moodle XML.*one correct answer/ })).toBeDisabled();
});
it("keeps the last valid duration on the cover while clearing and blurring the panel", () => {
  const { container } = open(forensicsTest);
  fireEvent.click(screen.getByRole("button", { name: "Paper format" }));
  const minutes = screen.getByLabelText("Duration (minutes)");
  fireEvent.change(minutes, { target: { value: "120" } });
  fireEvent.change(minutes, { target: { value: "" } });
  expect(minutes).toHaveValue(null);
  expect(container.querySelector(".ex-live .ex-duration")).toHaveTextContent("2 hours");
  fireEvent.blur(minutes);
  expect(minutes).toHaveValue(120);
  expect(screen.getByLabelText("Duration in minutes")).toHaveValue("120");
});
it("omits the confidentiality item when off and finds gaps in named sections", () => {
  expect(summary({ ...osFinal.format, confidential: false })).toBe("(10/100) · English");
  expect(nextSectionTitle(forensicsTest.sections.slice(1))).toBe("Section A");
  expect(
    nextSectionTitle([{ title: " section a " }, { title: "Section B (Objective Questions)" }]),
  ).toBe("Section C");
});
it("groups section and part headings with the first question before the first legal break", () => {
  const doc = structuredClone(osFinal);
  doc.sections[0]!.questions[0]!.group = "Part 1";
  const { container } = open(doc);
  const block = container.querySelector(".ex-ruler > div")!;
  expect(block.querySelector(".ex-section")).toBeTruthy();
  expect(block.querySelector(".ex-group")).toHaveTextContent("Part 1");
  expect(block.querySelector(".ex-node .ex-part .ex-part")).toHaveTextContent("Two students");
  expect(block.querySelector("[data-break]")).toHaveTextContent("blocking read");
});
it("uses the first scenario, stem, part or sub-part in the outline", () => {
  const doc = structuredClone(osFinal);
  const qs = doc.sections[0]!.questions;
  delete qs[3]!.scenario;
  qs[3]!.stem = "Question stem";
  qs[1]!.stem = "After scenario";
  qs[1]!.scenario = [
    { id: "a", kind: "text", text: "  " },
    { id: "b", kind: "text", text: "Scenario first" },
  ];
  const { container } = open(doc);
  const labels = Array.from(container.querySelectorAll(".ex-outline button[title]"), (b) =>
    b.getAttribute("title"),
  );
  expect(labels).toEqual([
    expect.stringContaining("Two students"),
    "Scenario first",
    expect.stringContaining("A disk head"),
    "Question stem",
  ]);
});
