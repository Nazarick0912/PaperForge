import "../store/isolateTests";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { seedSources } from "../data";
import { addSource, getWorkspace } from "../store";
import { defaults, filterSources } from "./library";
import { enqueue, finishInterrupted, rejection, sourceFor } from "./uploads";
import { ExamComposer } from "../exam/Composer";
import { Shell } from "../shell/Shell";
import { SourcesPage } from "./index";

afterEach(() => vi.useRealTimers());

it("matches excerpts and filenames, combined with format and course", () => {
  const filters = { ...defaults, course: "CSC 2103", format: "pdf" };
  expect(
    filterSources(seedSources, { ...filters, query: "non-negative weights" }).map((s) => s.id),
  ).toEqual(["graphs"]);
  expect(filterSources(seedSources, { ...filters, query: "TREES_CH03" }).map((s) => s.id)).toEqual([
    "trees",
  ]);
  expect(filterSources(seedSources, { ...filters, query: "Trees", format: "docx" })).toEqual([]);
});
it("opens a source by URL and switches between linked documents and real figures", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/sources?open=graphs"]}>
      <SourcesPage />
    </MemoryRouter>,
  );
  const drawer = within(screen.getByRole("dialog"));
  expect(drawer.getByText("Graph representation")).toBeTruthy();
  fireEvent.click(drawer.getByRole("tab", { name: "Figures and tables" }));
  expect(drawer.getAllByRole("img").length).toBeGreaterThan(0);
  fireEvent.click(drawer.getByRole("tab", { name: "Used in" }));
  expect(drawer.getByRole("link", { name: /Final examination/ }).getAttribute("href")).toBe(
    "/prototype/exams/final",
  );
  fireEvent.click(drawer.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("rejects unsupported, empty and oversized inputs and accepts exactly 50 MB", () => {
  const size = 50 * 1024 * 1024;
  expect(rejection({ name: "file.PPTX", size })).toBeUndefined();
  expect(rejection({ name: "file.pdf", size: size + 1 })).toMatch(/50 MB/);
  expect(rejection({ name: "file.pdf.zip", size })).toMatch(/PDF/);
  expect(rejection({ name: "file.docx", size: 0 })).toMatch(/empty/);
});
it("reads multiple subjects in the background at the chosen speed", () => {
  vi.useFakeTimers();
  const first = sourceFor({ name: "graph_algorithms.PDF", size: 4096 }, "", "Lecture notes");
  const second = sourceFor({ name: "week-2.docx", size: 10500 }, "BIO 1105", "Lab manual");
  expect(first).toMatchObject({
    title: "Graph algorithms",
    format: "pdf",
    courseCode: "CSC 2103",
    sizeLabel: "4 KB",
  });
  expect(second.subject).toBe("cell-biology");
  expect(second.sections.length).toBeGreaterThan(0);
  enqueue(first, false);
  enqueue(second, true);
  const lookup = (id: string) => getWorkspace().sources.find((s) => s.id === id)!;
  vi.advanceTimersByTime(2500);
  expect(lookup(first.id).statusNote).toBe("Reading pages");
  vi.advanceTimersByTime(7500);
  expect(lookup(first.id).status).toBe("ready");
  expect(lookup(second.id).status).toBe("processing");
  vi.advanceTimersByTime(20000);
  expect(lookup(second.id).status).toBe("ready");
});
it("recovers a saved processing source without a live timer after a reload", () => {
  const item = sourceFor({ name: "unfamiliar.pptx", size: 3072 }, "", "Reading");
  addSource(item);
  finishInterrupted();
  expect(getWorkspace().sources.find((s) => s.id === item.id)).toMatchObject({
    status: "ready",
    sections: item.sections,
    topics: item.topics,
  });
});

it("preserves library filters while reading in the background and opens the result from another page", () => {
  vi.useFakeTimers();
  render(
    <MemoryRouter initialEntries={["/prototype/sources?search=unmatched&format=docx"]}>
      <Shell>
        <Routes>
          <Route path="/prototype/sources" element={<SourcesPage />} />
          <Route path="/prototype" element={<h1>Dashboard</h1>} />
        </Routes>
      </Shell>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Upload document" }));
  const upload = within(screen.getByRole("dialog"));
  fireEvent.change(upload.getByLabelText("Choose documents"), {
    target: { files: [new File(["pdf"], "HIS2010 Decolonisation in Southeast Asia.pdf")] },
  });
  fireEvent.click(upload.getByRole("button", { name: "Upload" }));
  fireEvent.click(upload.getByRole("button", { name: "Continue in background" }));
  expect(screen.getByRole("searchbox")).toHaveValue("unmatched");
  expect(screen.getByLabelText("Format")).toHaveValue("docx");
  expect(screen.getByRole("status")).toHaveTextContent("Uploading · HIS2010");
  fireEvent.click(screen.getByRole("link", { name: "Dashboard" }));
  act(() => vi.advanceTimersByTime(2500));
  expect(screen.getByRole("status")).toHaveTextContent("Reading pages · HIS2010");
  act(() => vi.advanceTimersByTime(7500));
  fireEvent.click(screen.getByRole("button", { name: "Open source" }));
  expect(screen.getByRole("searchbox")).toHaveValue("unmatched");
  expect(screen.getByLabelText("Format")).toHaveValue("docx");
  expect(within(screen.getByRole("dialog")).getByLabelText("Course")).toHaveValue("HIS 2010");
});

it("adds other courses in the drawer and upload and shares them with the library and composer", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/sources?open=graphs"]}>
      <Routes>
        <Route path="/prototype/sources" element={<SourcesPage />} />
        <Route path="/prototype/exams/new" element={<ExamComposer />} />
      </Routes>
    </MemoryRouter>,
  );
  const drawer = within(screen.getByRole("dialog"));
  fireEvent.change(drawer.getByLabelText("Course"), {
    target: { value: drawer.getByRole("option", { name: "Other course…" }).getAttribute("value") },
  });
  fireEvent.change(drawer.getByLabelText("Course code"), { target: { value: "  phy3010 " } });
  fireEvent.click(drawer.getByRole("button", { name: "Add course" }));
  expect(drawer.getByLabelText("Course")).toHaveValue("PHY 3010");
  fireEvent.click(drawer.getByRole("button", { name: "Close" }));
  expect(screen.getByLabelText("Course")).toHaveTextContent("PHY 3010");
  fireEvent.click(screen.getByRole("button", { name: "Upload document" }));
  const upload = within(screen.getByRole("dialog"));
  expect(upload.getByRole("option", { name: "PHY 3010" })).toBeInTheDocument();
  fireEvent.change(upload.getByLabelText("Course"), {
    target: { value: upload.getByRole("option", { name: "Other course…" }).getAttribute("value") },
  });
  fireEvent.change(upload.getByLabelText("Course code"), { target: { value: "SOC-2025" } });
  fireEvent.click(upload.getByRole("button", { name: "Add course" }));
  expect(upload.getByLabelText("Course")).toHaveValue("SOC 2025");
  fireEvent.click(upload.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText("Course")).toHaveTextContent("SOC 2025");
  fireEvent.click(screen.getByText("Graph Algorithms and Minimum Spanning Trees"));
  fireEvent.click(screen.getByRole("button", { name: "Create exam" }));
  const course = screen.getByLabelText<HTMLInputElement>("Course code");
  expect(course).toHaveValue("PHY 3010");
  expect(Array.from(course.list!.options, (option) => option.value)).toContain("SOC 2025");
});

it("returns from an exam to the matching library section with search preserved", async () => {
  function Location() {
    return <output>{useLocation().search}</output>;
  }
  render(
    <MemoryRouter initialEntries={["/prototype/sources"]}>
      <Location />
      <Routes>
        <Route path="/prototype/sources" element={<SourcesPage />} />
        <Route path="/prototype/exams/new" element={<ExamComposer />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "non-negative weights" } });
  fireEvent.click(screen.getByText("Graph Algorithms and Minimum Spanning Trees"));
  fireEvent.click(screen.getByRole("button", { name: "Create exam" }));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByRole("dialog")).toBeVisible();
  expect(screen.getByLabelText("Search sources")).toHaveValue("non-negative weights");
  expect(screen.getByText("?search=non-negative+weights&open=graphs&page=11")).toBeInTheDocument();
});

it("opens the flagged table from an alert and lets the lecturer edit its course and type", () => {
  render(
    <MemoryRouter initialEntries={["/prototype/sources?open=trees&review=1"]}>
      <SourcesPage />
    </MemoryRouter>,
  );
  const panel = within(screen.getByRole("dialog"));
  expect(panel.getByRole("tab", { name: "Figures and tables" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(panel.getByRole("button", { name: "Mark as checked" })).toBeVisible();
  expect(panel.getAllByRole("figure")[0]).toHaveTextContent("Page 11");
  fireEvent.change(panel.getByLabelText("Course"), { target: { value: "" } });
  expect(panel.getByText("Add course")).toBeInTheDocument();
  fireEvent.change(panel.getByLabelText("Course"), { target: { value: "MTH 1204" } });
  fireEvent.change(panel.getByLabelText("Document type"), { target: { value: "Reading" } });
  expect(getWorkspace().sources.find((s) => s.id === "trees")).toMatchObject({
    courseCode: "MTH 1204",
    kind: "Reading",
  });
});
