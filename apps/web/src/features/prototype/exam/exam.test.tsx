import "../store/isolateTests";
import { Figure } from "../figures";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { examBank, sectionsForUpload, seedSources, seedDocs } from "../data";
import {
  clearWorkingCopy,
  paperMarks,
  questionMarks,
  sectionMarks,
  setWorkingCopy,
} from "../store";
import type { Source } from "../types";
import { ExamEditor } from "./Editor";
import { ExamComposer } from "./Composer";
import {
  evenOut,
  generateExam,
  preset,
  rewrites,
  rewrite,
  rowTotal,
  scaleQuestion,
  sumPlan,
} from "./generation";
import { moodleXML } from "./moodle";
import { paginate } from "./pagination";

const plan = preset("Short answers + long questions");
const settings = {
  title: "A & B",
  courseCode: "CSC 2103",
  durationMinutes: 90,
  balance: "Balanced" as const,
  targetMarks: 73,
  rows: evenOut(plan, 73),
};
const graph = seedSources.find((s) => s.id === "graphs")!;
const trees = seedSources.find((s) => s.id === "trees")!;

it("blocks generation until sources and marks are complete, with one-click reconciliation", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/exams/new?source=graphs"]}>
      <ExamComposer />
    </MemoryRouter>,
  );
  const title = screen.getByLabelText("Title");
  const pastPaper = screen.getByLabelText("Past paper for structure (optional)");
  expect(title).toHaveValue(graph.title + " test");
  fireEvent.change(pastPaper, { target: { value: "past" } });
  expect(title).toHaveValue("Final examination (2)");
  fireEvent.change(title, { target: { value: "Midterm examination" } });
  fireEvent.change(pastPaper, { target: { value: "" } });
  expect(title).toHaveValue("Midterm examination");
  const generate = screen.getByRole("button", { name: /^Generate \d+ questions?$/ });
  expect(generate).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Total marks"), { target: { value: "73" } });
  expect(generate).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Even out marks" }));
  expect(screen.getByText(/73 of 73 marks/)).toBeVisible();
  expect(generate).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Remove " + graph.title }));
  expect(generate).toBeDisabled();
});

it("updates totals in place and lets a lecturer review, revert and undo a rewrite", () => {
  vi.useFakeTimers();
  try {
    render(
      <MemoryRouter initialEntries={["/prototype/exams/final"]}>
        <Routes>
          <Route path="/prototype/exams/:id" element={<ExamEditor />} />
        </Routes>
      </MemoryRouter>,
    );
    const first = within(screen.getByRole("region", { name: "Question 1 and tools" }));
    const stem = () => first.getByRole("textbox", { name: "Question 1" }).textContent;
    const original = stem();
    fireEvent.change(first.getByLabelText("Question 1 part a marks"), { target: { value: "16" } });
    expect(screen.getByLabelText("Marks allocated")).toHaveValue(100);
    fireEvent.click(screen.getByLabelText("Marking scheme"));
    expect(first.getByText("Points add up to 4 of 16 marks.")).toBeVisible();
    fireEvent.change(first.getByLabelText("Question 1 part a marking point 1 marks"), {
      target: { value: "14" },
    });
    expect(first.queryByText(/Points add up/)).toBeNull();
    fireEvent.click(first.getByRole("button", { name: "Rewrite" }));
    const dialog = within(screen.getByRole("dialog", { name: "Rewrite" }));
    fireEvent.click(dialog.getByRole("button", { name: "Make it harder" }));
    act(() => vi.advanceTimersByTime(1400));
    const revised = stem();
    expect(revised).not.toBe(original);
    fireEvent.click(first.getByRole("button", { name: "Revert" }));
    expect(stem()).toBe(original);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(stem()).toBe(original);
    expect(first.getByText("Points add up to 4 of 16 marks.")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("focuses the unfinished exam part from the export notice after an earlier inline equation", () => {
  const doc = structuredClone(seedDocs.find((item) => item.id === "final"));
  if (doc?.kind !== "exam") throw new Error("Expected the seeded final exam");
  const first = doc.sections[0]!.questions[0]!;
  first.parts[0]!.stem += " $x+1$";
  first.parts.push({ id: "empty-part", stem: "", marks: 2, marking: [], answerLines: 3 });
  setWorkingCopy(doc);
  try {
    render(
      <MemoryRouter initialEntries={["/prototype/exams/final"]}>
        <Routes>
          <Route path="/prototype/exams/:id" element={<ExamEditor />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(
      screen.getByLabelText("Question 1 part a").querySelector('[contenteditable="false"]'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    fireEvent.click(screen.getByRole("link", { name: "Question 1 (c) is empty." }));
    expect(screen.getByLabelText("Question 1 part c")).toHaveFocus();
  } finally {
    act(() => clearWorkingCopy(doc.id));
  }
});

it("apportions every target exactly without changing planned question counts", () => {
  expect(evenOut(plan, 80).map((r) => [r.each, r.extra])).toEqual([
    [7, 0],
    [13, 0],
  ]);
  for (let n = 8; n <= 160; n++) {
    const rows = evenOut(plan, n);
    expect(sumPlan(rows)).toBe(n);
    expect(rows.map((r) => r.count)).toEqual([4, 4]);
    expect(rows.every((r) => r.each > 0 && r.extra < r.count)).toBe(true);
  }
});

it("scales only within the natural range without mutating the bank", () => {
  const q = examBank("algorithms")[0]!.variants.harder;
  const snapshot = structuredClone(q);
  for (const n of [1, 2, 3, 5, 25, 100]) expect(() => scaleQuestion(q, n)).toThrow(RangeError);
  for (const n of [10, 12, 18]) {
    const scaled = scaleQuestion(q, n);
    expect(questionMarks(scaled)).toBe(n);
    for (const p of scaled.parts.length ? scaled.parts : [scaled]) {
      expect(p.marking.length).toBeGreaterThan(0);
      expect(p.marking.every((m) => m.marks >= 1 && Number.isInteger(m.marks))).toBe(true);
      expect(p.marking.reduce((sum, m) => sum + m.marks, 0)).toBe(p.marks);
    }
  }
  expect(q).toEqual(snapshot);
});

it("uses selected subjects and real excerpts and keeps the past paper out of content", () => {
  const sources = [graph, trees];
  const doc = generateExam({
    ...settings,
    sources,
    past: seedSources.find((s) => s.kind === "Past paper"),
  });
  const questions = doc.sections.flatMap((s) => s.questions);
  expect(doc.sections.map(sectionMarks)).toEqual(settings.rows.map(rowTotal));
  expect(paperMarks(doc)).toBe(settings.targetMarks);
  expect(questions.map((q) => q.citations[0]!.sourceId)).toEqual(
    Array(4).fill(["graphs", "trees"]).flat(),
  );
  expect(new Set(questions.map((q) => q.stem)).size).toBe(8);
  for (const q of questions) {
    expect(q).not.toHaveProperty("variants");
    const c = q.citations[0]!;
    expect(sources.find((s) => s.id === c.sourceId)!.sections).toContainEqual(
      expect.objectContaining({ page: c.page, excerpt: c.snippet }),
    );
  }
});

it.each(["general", "cell-biology", "linear-algebra", "microeconomics", "algorithms"] as const)(
  "cites the actual %s upload without recycling an item",
  (subject) => {
    const title = "New reading";
    const source: Source = {
      ...graph,
      ...sectionsForUpload(subject, title),
      subject,
      id: "new",
      title,
    };
    const doc = generateExam({ ...settings, sources: [source] });
    const questions = doc.sections.flatMap((s) => s.questions);
    expect(new Set(questions.map((q) => q.stem)).size).toBe(8);
    expect(questions.every((q) => q.citations[0]?.sourceId === "new")).toBe(true);
    expect(
      questions.every((q) =>
        subject === "general" ? q.topic === source.title : source.topics.includes(q.topic),
      ),
    ).toBe(true);
    expect(paperMarks(doc)).toBe(73);
  },
);

it("rewrites one question without changing its identity, points budget or source scope", () => {
  const sources = [graph];
  const questions = generateExam({ ...settings, sources }).sections[0]!.questions;
  const q = questions[0]!;
  for (const mode of rewrites) {
    const next = rewrite(q, mode, "", sources, questions);
    expect(next.stem).not.toEqual(q.stem);
    expect(next.id).toBe(q.id);
    expect(next.citations[0]?.sourceId).toBe(graph.id);
    expect(questionMarks(next)).toBe(questionMarks(q));
  }
});

it("keeps headings with questions and only splits taller blocks at measured boundaries", () => {
  const pages = paginate(
    [
      { height: 60 },
      { height: 12, heading: true },
      { height: 80 },
      { height: 181, breaks: [25, 81, 110] },
    ],
    100,
  );
  expect(pages.map((p) => p.map((s) => s.index))).toEqual([[0], [1, 2], [3], [3]]);
  expect(pages[2]).toEqual([{ index: 3, offset: 0, height: 81 }]);
  expect(pages[3]).toEqual([{ index: 3, offset: 81, height: 100 }]);
});

it("produces parseable essay XML with safe HTML, instructor-only points, maths and exact grades", () => {
  const doc = generateExam({ ...settings, sources: [graph] });
  const questions = doc.sections.flatMap((s) => s.questions);
  questions[0]!.stem = "If $x<y$, explain <i>A & B</i> and $$x+y$$.\u0001";
  doc.instructions[0] = "Answer all.\nWrite clearly.";
  questions[0]!.marking[0]!.text = "Method\nConclusion";
  const xml = new DOMParser().parseFromString(moodleXML(doc), "application/xml");
  expect(xml.querySelector("parsererror")).toBeNull();
  expect(xml.querySelectorAll('quiz > question[type="essay"]')).toHaveLength(questions.length);
  const text = xml.querySelector("questiontext text")!.textContent!;
  const html = new DOMParser().parseFromString(text, "text/html");
  expect(html.querySelector("br")).toBeTruthy();
  expect(xml.querySelector("graderinfo text")!.textContent).toContain("Method<br>Conclusion");
  expect(html.body.lastElementChild!.textContent).toBe(
    "If \\(x<y\\), explain <i>A & B</i> and \\[x+y\\].",
  );
  expect(html.querySelector("i")).toBeNull();
  expect(xml.querySelector("graderinfo text")!.textContent).toContain("[");
  expect([...xml.querySelectorAll("defaultgrade")].map((x) => Number(x.textContent))).toEqual(
    questions.map(questionMarks),
  );
});

it("replaces a ten-mark problem with an unused multipart bank problem of the same weight", () => {
  const paper = seedDocs.find((d) => d.kind === "exam" && d.id === "final");
  if (paper?.kind !== "exam") throw Error("Expected an exam");
  const all = paper.sections.flatMap((s) => s.questions);
  const q = all[0]!;
  const next = rewrite(q, "Different question", "", [graph, trees], all);
  const unused = examBank("algorithms").filter(
    (row) => !all.some((item) => item.stem === row.stem),
  );
  expect(unused.map((row) => row.stem)).toContain(next.stem);
  expect(next.parts).toHaveLength(q.parts.length);
  expect(questionMarks(next)).toBe(10);
  for (const part of next.parts)
    expect(part.marking.reduce((n, m) => n + m.marks, 0)).toBe(part.marks);
});
it("keeps multiple tasks when only variants or general material remain", () => {
  const all = [...examBank("algorithms")];
  const q = all[0]!;
  const next = rewrite(q, "Different question", "", [graph, trees], all);
  expect(next.parts.length).toBeGreaterThanOrEqual(2);
  expect(next).toBe(q);
  expect(questionMarks(next)).toBe(questionMarks(q));
  const fallback = rewrite(q, "Different question", "", [{ ...graph, subject: "general" }], all);
  expect(fallback.parts.length).toBeGreaterThanOrEqual(2);
  expect(questionMarks(fallback)).toBe(questionMarks(q));
  expect(fallback.stem).not.toBe(q.stem);
});

it("offers successive multipart bank problems and preserves the question on exhaustion", () => {
  const paper = seedDocs.find((d) => d.kind === "exam" && d.id === "final");
  if (paper?.kind !== "exam") throw Error("Expected an exam");
  const [original, ...other] = paper.sections.flatMap((s) => s.questions);
  if (!original) throw Error("Expected an exam question");
  const bank = examBank("algorithms");
  const previous = new Set([original.origin!]);
  let current = original;
  for (let i = 0; i < 3; i++) {
    const next = rewrite(
      current,
      "Different question",
      "",
      [graph, trees],
      [current, ...other],
      previous,
    );
    expect(bank.map((row) => row.stem)).toContain(next.stem);
    expect(previous.has(next.origin!)).toBe(false);
    expect(other.map((item) => item.stem)).not.toContain(next.stem);
    expect(next.id).toBe(original.id);
    expect(next.parts.length).toBeGreaterThanOrEqual(2);
    expect(questionMarks(next)).toBe(questionMarks(original));
    previous.add(next.origin!);
    current = next;
  }
  for (const row of bank)
    for (const item of [row, ...Object.values(row.variants)]) previous.add(item.origin!);
  expect(
    rewrite(current, "Different question", "", [graph, trees], [current, ...other], previous),
  ).toBe(current);
});

it("offers a supported plan instead of padding a paper", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/exams/new?source=lab"]}>
      <ExamComposer />
    </MemoryRouter>,
  );
  expect(screen.getByLabelText("Title")).toHaveValue(
    "Lab Manual: Osmosis and Enzyme Kinetics test",
  );
  expect(screen.getByLabelText("Duration (minutes)")).toHaveValue(120);
  const generate = () => screen.getByRole("button", { name: /^Generate \d+ questions?$/ });
  fireEvent.change(screen.getByLabelText("Questions in section 1"), { target: { value: "20" } });
  fireEvent.change(screen.getByLabelText("Total marks"), { target: { value: "140" } });
  expect(generate()).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Use 8 questions/ }));
  expect(generate()).toBeEnabled();
  expect(screen.getByLabelText("Total marks")).toHaveValue(60);
});
it("withholds results in question diagrams and keeps them on the scheme", () => {
  const { container, rerender } = render(<Figure id="osmosis-cells" question />);
  expect(container.textContent).not.toMatch(/Swells|Stable|Shrinks/);
  expect(container.querySelectorAll("path,line,polygon")).toHaveLength(0);
  expect(container.querySelectorAll('circle[r="32"]')).toHaveLength(3);
  rerender(<Figure id="osmosis-cells" />);
  expect(container.textContent).toContain("Swells");
  rerender(<Figure id="market-equilibrium" question />);
  expect(container.textContent).not.toContain("30");
  rerender(<Figure id="michaelis-menten" question />);
  expect(container.textContent).not.toContain("Kₘ");
  rerender(<Figure id="eigenvectors" question />);
  expect(container.textContent).not.toContain("Av");
  rerender(<Figure id="mst-result" question />);
  const network = container.innerHTML;
  rerender(<Figure id="weighted-graph" question />);
  expect(container.innerHTML).toEqual(network);
});

it("fills available space with complete parts, including the first block of a section", () => {
  const pages = paginate([{ height: 58 }, { height: 70, parts: [38] }], 100);
  expect(pages.map((p) => p.map((s) => s.height))).toEqual([[58, 38], [32]]);
  const tight = paginate([{ height: 58 }, { height: 70, parts: [38] }, { height: 60 }], 100);
  expect(tight.map((p) => p.map((s) => s.height))).toEqual([
    [58, 38],
    [32, 60],
  ]);
  const paper = paginate(
    [{ height: 35 }, { height: 10, heading: true }, { height: 80, parts: [50] }],
    100,
  );
  expect(paper.map((p) => p.map((s) => s.height))).toEqual([[35, 10, 50], [30]]);
  const oversized = paginate([{ height: 140, parts: [70] }], 100);
  expect(oversized.map((p) => p.map((s) => s.height))).toEqual([[70], [70]]);
});

it("focuses and changes the target total independently of allocated marks", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/exams/final?field=marks"]}>
      <Routes>
        <Route path="/prototype/exams/:id" element={<ExamEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  const target = screen.getByLabelText("Target marks");
  expect(target).toHaveFocus();
  const total = screen.getByLabelText("Marks allocated");
  const before = total.getAttribute("value");
  fireEvent.change(target, { target: { value: "90" } });
  expect(total).toHaveAttribute("max", "90");
  expect(total).toHaveAttribute("value", before);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(target).toHaveValue("100");
});
it("rebalances all marking points and leaves a harder multipart problem free of headings", () => {
  const q = examBank("microeconomics").find((row) => row.id === "m1")!;
  const sources = seedSources.filter((s) => s.subject === "microeconomics");
  const next = rewrite(q, "Reword more clearly", "worth 8 marks", sources, [q]);
  expect(questionMarks(next)).toBe(8);
  for (const p of next.parts)
    expect(p.marking.reduce((n, item) => n + item.marks, 0)).toBe(p.marks);
  const harder = rewrite(q, "Make it harder", "", sources, [q]);
  expect(harder.parts.length).toBeGreaterThan(q.parts.length);
  expect(harder.stem).not.toContain("An increase in supply");
});

it("warns when the question and grading no longer match the authored diagram", () => {
  const doc = structuredClone(seedDocs.find((d) => d.id === "final"));
  if (doc?.kind !== "exam") throw Error();
  const q = doc.sections[0]!.questions[0]!;
  q.figureId = "delivery-fees";
  setWorkingCopy(doc);
  render(
    <MemoryRouter initialEntries={["/prototype/exams/final"]}>
      <Routes>
        <Route path="/prototype/exams/:id" element={<ExamEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(
    within(screen.getByRole("region", { name: "Question 1 and tools" })).getByText(
      /Check the question and marking scheme against the figure/,
    ),
  ).toBeVisible();
  expect(rewrite(q, "Make it harder", "", [graph], [q])).toBe(q);
});
