import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { documentResponse } from "../../tests/document-response";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, Routes, Route } from "react-router";
import {
  AssessmentPresentationProfileSchema,
  ExamBlueprintCandidateSchema,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  createWorkingDraftFromCandidate,
  GenerateExamAssessmentRequestSchema,
  SaveExamBlueprintDraftRequestSchema,
  type ExamBlueprintDraftDetailResponse,
} from "@paperforge/shared";
import { getWorkspace, reload, setWorkspaceUser, starterText } from "../../lib/workspace";
import { getExamGenerationCapabilities } from "../../lib/api/exams";
import { Toaster } from "../../components/studio";
import { ExamEditor, ExamComposer, ExamHub } from "./index";

const uid = () => crypto.randomUUID();
const id = uid(),
  source = uid(),
  past = uid(),
  blueprintId = uid();
const text = (text: string) => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
});
const q = {
  id: uid(),
  kind: "question",
  prompt: text("Find the derivative."),
  sourceReferences: [{ documentId: source }],
  marksHundredths: 200,
  cognitiveLevel: "apply",
  difficulty: "medium",
  marking: {
    mode: "descriptive",
    modelAnswer: text("2x"),
    guidance: text("Award for the correct power."),
  },
};
const exam = {
  kind: "exam",
  id,
  title: "Calculus",
  sourceReferences: q.sourceReferences,
  sections: [{ title: "Short answers", id: uid(), answeringPolicy: { mode: "all" }, items: [q] }],
};
const summary = {
  id,
  kind: "exam",
  title: exam.title,
  course: null,
  subject: null,
  createdAt: null,
  updatedAt: null,
  totalMarks: 2,
  questionCount: 1,
};
const generated = {
  mode: "mock",
  deduplicated: false,
  assessment: exam,
  summary: {
    assessmentId: id,
    title: exam.title,
    isMockGenerated: true,
    sectionCount: 1,
    leafCount: 1,
    offeredMarksHundredths: 200,
    requiredMarksHundredths: 200,
    instructionalSourceCount: 1,
  },
};
const fetcher = vi.fn<typeof fetch>();
const json = (data: unknown) =>
  data && typeof data === "object" && "kind" in data && data.kind === "exam"
    ? documentResponse(data)
    : Response.json(data);
const conflict = () =>
  Response.json(
    { error: { code: "HTTP_ERROR", message: "This paper is protected." } },
    { status: 409 },
  );
let sourceFile: { fileName: string; format: "pdf" | "docx" };
let handle: (path: string, method: string, body: unknown) => Response | undefined;
const calls = (suffix: string) =>
  fetcher.mock.calls.filter(([url]) => String(url).endsWith(suffix));
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method === "PUT");
const body = (call: Parameters<typeof fetch>) => JSON.parse(String(call[1]?.body));
beforeEach(() => {
  sourceFile = { fileName: "Functions.pdf", format: "pdf" };
  setWorkspaceUser(uid());
  handle = () => undefined;
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (url, init) => {
      const path = String(url).slice("/api/v1".length);
      const method = init?.method ?? "GET";
      const input = init?.body ? JSON.parse(String(init.body)) : undefined;
      const response = handle(path, method, input);
      if (response) return response;
      if (method === "PUT") return json(input);
      if (method === "PATCH")
        return json({
          id,
          courseCode: input.courseCode,
          status: "draft",
          createdAt: null,
          updatedAt: null,
        });
      if (method === "DELETE") return conflict();
      if (path === "/assessments") return json([summary]);
      if (path === "/assessments/" + id) return json(exam);
      if (path === "/courses") return json({ courses: [] });
      if (path === "/slides") return json({ decks: [] });
      if (path === "/sources/" + source)
        return json({
          source: {
            id: source,
            ...sourceFile,
            status: "ready",
            warnings: [],
            segments: [{ id: uid(), text: "A function." }],
          },
        });
      if (path === "/sources")
        return json({
          sources: [source, past].map((id, i) => ({
            id,
            ...(i ? { fileName: "Final.pdf", format: "pdf" } : sourceFile),
            status: "ready",
            segmentCount: 1,
            warningCount: 0,
            retainedVisualCount: 0,
            unresolvedVisualCount: 0,
          })),
        });
      if (path === "/exams/blueprint-drafts") return json({ drafts: [] });
      if (path.startsWith("/exams/generation/capabilities"))
        return json({
          defaultMode: "mock",
          liveEnabled: false,
          liveAvailable: false,
          requiresExternalDisclosure: true,
        });
      if (path === "/exams/generate") return json(generated);
      if (path.endsWith("/rewrite"))
        return json({
          questionId: q.id,
          provider: "mock",
          modelId: "test",
          originalQuestion: q,
          proposedQuestion: { ...q, prompt: text("Differentiate this function.") },
        });
      if (path.endsWith("/preview")) return json({ html: "<h1>" + input.view + "</h1>" });
      throw new Error("Unexpected " + path);
    }),
  );
});
it("keeps large exam selections intact without an oversized query string", async () => {
  const instructionalReferences = Array.from({ length: 900 }, () => ({
    documentId: source,
    segmentId: uid(),
  }));
  const options = await getExamGenerationCapabilities({ blueprintId, instructionalReferences });
  expect(options.defaultMode).toBe("mock");
  const check = calls("/exams/generation/capabilities")[0]!;
  expect(check[1]?.method).toBe("POST");
  expect(body(check)).toEqual({ blueprintId, instructionalReferences });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setWorkspaceUser(null);
});
function open(url = "/exams/" + id, key = uid()) {
  const { pathname, search } = new URL(url, "https://example.org");
  return render(
    <MemoryRouter initialEntries={[{ pathname, search, key }]}>
      <Routes>
        <Route path="/exams" element={<ExamHub />} />
        <Route path="/exams/new" element={<ExamComposer />} />
        <Route path="/exams/:id" element={<ExamEditor />} />
      </Routes>
    </MemoryRouter>,
  );
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
async function compose() {
  open("/exams/new?source=" + source);
  await screen.findByLabelText("Remove Functions.pdf");
}

async function resumeReview(
  mode: "missing" | "needs-notes" | "saved-notes",
  scenario?:
    | "group"
    | "group-report"
    | "section"
    | "paper"
    | "choose"
    | "live-gemini"
    | "openai-compatible"
    | "stale"
    | "doubt",
) {
  const id = scenario === "choose" ? "ff000000-0000-4000-8000-000000000001" : uid(),
    sectionId = scenario === "choose" ? "aa000000-0000-4000-8000-000000000001" : uid(),
    partId = uid(),
    groupId = uid();
  const now = "2026-01-01T00:00:00.000Z";
  const missing = mode === "missing";
  const saved = mode === "saved-notes" || scenario === "stale";
  const printed = [{ basis: "required", marksHundredths: 500 }];
  const provider = scenario === "live-gemini" || scenario === "openai-compatible";
  const candidate = ExamBlueprintCandidateSchema.parse({
    id,
    title: "Synthetic geometry exam",
    structuralSourceReferences: [{ documentId: past }],
    statedTotals: scenario === "paper" || scenario === "choose" ? printed : undefined,
    sections: [
      {
        id: sectionId,
        title: "Section A",
        answeringPolicy:
          scenario === "choose" ? { mode: "choose", requiredCount: 1 } : { mode: "all" },
        statedTotals:
          scenario === "section"
            ? printed
            : scenario === "choose"
              ? [{ basis: "offered", marksHundredths: 1000 }]
              : undefined,
        items: [
          {
            id: groupId,
            kind: "group",
            statedTotals: scenario === "group" || scenario === "group-report" ? printed : undefined,
            children: [
              ...(scenario === "group-report" ? [{ id: uid(), kind: "question" }] : []),
              ...(scenario === "group"
                ? [{ id: uid(), kind: "question", marksHundredths: 200 }]
                : []),
              {
                id: partId,
                kind: "question",
                ...(missing ? {} : { marksHundredths: 500 }),
              },
            ],
          },
          ...(scenario === "choose" ? [{ id: uid(), kind: "question", marksHundredths: 500 }] : []),
        ],
      },
    ],
    extractionIssues: (missing
      ? [
          {
            code: "MISSING_MARKS",
            targetId: scenario === "group-report" ? groupId : partId,
            message:
              provider || scenario === "doubt"
                ? "No mark is printed for Q1"
                : "No mark was printed.",
            resolution: scenario === "doubt" ? undefined : "enter-mark",
          },
        ]
      : [
          {
            code: "MISSING_MARKS",
            targetId: partId,
            message: "The proposed mark could not be verified.",
          },
          {
            code: "OTHER_EXTRACTION_ISSUE",
            targetId: partId,
            message: "The mark may belong to another question.",
          },
          {
            code: "INVALID_CHOICE_RULE",
            targetId: sectionId,
            message: "The printed rules conflict.",
          },
          { code: "TOTAL_MISMATCH", targetId: id, message: "The stated total disagrees." },
        ]
    ).map((issue) => ({ ...issue, severity: "blocking" })),
  });
  const workingDraft = createWorkingDraftFromCandidate(candidate, "Geometry practice");
  if (scenario === "stale") {
    const group = workingDraft.sections[0]!.items[0]!;
    const part = group.kind === "group" && group.children[0];
    if (!part || part.kind !== "question") throw new Error("Expected a part");
    part.rawMarks = "3";
  }
  const count = candidate.extractionIssues.length;
  const detail: ExamBlueprintDraftDetailResponse = {
    draft: {
      id,
      sourceDocumentId: past,
      sourceFileName: "synthetic-review.pdf",
      extractionMode: provider ? scenario : "offline",
      revision: 1,
      originalCandidate: candidate,
      workingDraft,
      createdAt: now,
      updatedAt: now,
      reviewDecisions: saved
        ? candidate.extractionIssues.map((issue, index) => ({
            findingKey: computeExamBlueprintFindingKey(issue, index),
            findingIndex: index,
            status: "resolved",
            note: scenario === "stale" ? "Verified 3 marks" : "Checked the printed paper.",
            contextFingerprint: computeExamBlueprintFindingContextFingerprint(
              workingDraft,
              issue.targetId,
            ),
            decidedAt: now,
          }))
        : [],
    },
    eligibility: {
      eligible: saved,
      structuralValid: !missing,
      marksDeterminate: !missing,
      offeredMarksHundredths: missing ? null : 500,
      requiredMarksHundredths: missing ? null : 500,
      mandatoryBlockingCount: count,
      resolvedBlockingCount: saved ? count : 0,
      outdatedBlockingCount: 0,
      warningCount: 0,
      reviewedWarningCount: 0,
      isCurrentRevisionConfirmed: false,
      blockers: [],
    },
    confirmations: [],
  };
  handle = (path, method, input) => {
    if (path.endsWith("/blueprint-drafts"))
      return json({
        drafts: [
          {
            id,
            sourceDocumentId: past,
            sourceFileName: detail.draft.sourceFileName,
            title: workingDraft.title,
            extractionMode: detail.draft.extractionMode,
            revision: 1,
            blockingFindingCount: count,
            unresolvedBlockingCount: saved ? 0 : count,
            warningCount: 0,
            confirmationCount: 0,
            isCurrentRevisionConfirmed: false,
            isEligibleForConfirmation: saved,
            createdAt: now,
            updatedAt: now,
          },
        ],
      });
    if (path.endsWith("/" + id) && method === "GET") return json(detail);
    if (path.endsWith("/" + id) && method === "PUT" && missing) {
      const next = SaveExamBlueprintDraftRequestSchema.parse(input);
      detail.draft.workingDraft = next.workingDraft;
      detail.draft.revision++;
      const eligible = detail.draft.revision === 2;
      Object.assign(detail.eligibility, { eligible, resolvedBlockingCount: Number(eligible) });
      return json(detail);
    }
    if (path.endsWith("/" + id) && method === "PUT" && mode === "needs-notes") {
      const next = SaveExamBlueprintDraftRequestSchema.parse(input);
      detail.draft.workingDraft = next.workingDraft;
      detail.draft.reviewDecisions = next.reviewDecisions.map((decision) => ({
        ...decision,
        findingIndex: 0,
        decidedAt: now,
      }));
      detail.draft.revision++;
      return json(detail);
    }
    return undefined;
  };
  await compose();
  await screen.findByLabelText("Resume a saved plan");
  change("Resume a saved plan", id);
  await screen.findByRole("heading", { name: "Review exam plan" });
}

it("updates missing-part review progress as the mark changes and follows server confirmation eligibility", async () => {
  await resumeReview("missing");
  expect(screen.getByText("0 of 1 required check complete")).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm plan" })).toBeDisabled();
  const mark = screen.getByLabelText(/ marks$/);
  for (const value of ["1.25", "3"]) {
    fireEvent.change(mark, { target: { value } });
    expect(screen.getByText(/Mark entered$/)).toBeVisible();
    expect(screen.getByText("1 of 1 required check complete")).toBeVisible();
  }
  expect(screen.queryByLabelText(/Explain why you are keeping this difference/)).toBeNull();
  click("Save plan");
  expect(await screen.findByRole("button", { name: "Confirm plan" })).toBeEnabled();
  expect(body(writes()[0]!)).toMatchObject({ reviewDecisions: [] });

  for (const value of ["0", ""]) {
    fireEvent.change(screen.getByLabelText(/ marks$/), { target: { value } });
    expect(screen.getByText(/Enter a mark$/)).toBeVisible();
    expect(screen.getByText("0 of 1 required check complete")).toBeVisible();
  }
  click("Save plan");
  expect(await screen.findByRole("button", { name: "Confirm plan" })).toBeDisabled();
});

it.each(["group", "section", "paper", "choose"] as const)(
  "explains a conflicting %s total and accepts a correction or note",
  async (scenario) => {
    await resumeReview("missing", scenario);
    const marks = screen.getAllByLabelText(/ marks$/);
    const target = marks[scenario === "group" ? 1 : 0]!;
    if (scenario === "choose") fireEvent.change(marks[1]!, { target: { value: "6" } });
    fireEvent.change(target, { target: { value: scenario === "group" ? "4" : "6" } });
    const conflicts = screen.getAllByText(/do not add up to the printed total/);
    expect(conflicts).toHaveLength(scenario === "choose" ? 2 : 1);
    if (scenario === "choose") expect(conflicts[1]).toHaveTextContent("Section A");
    expect(conflicts[0]).toHaveTextContent(
      scenario === "group" ? "Q1 (group)" : scenario === "section" ? "Section A" : "Paper",
    );
    expect(screen.getByText("0 of 1 required check complete")).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Explain why you are keeping this difference/), {
      target: { value: "Updated total" },
    });
    expect(screen.getByText("1 of 1 required check complete")).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Explain why you are keeping this difference/), {
      target: { value: "" },
    });
    if (scenario === "choose") fireEvent.change(marks[1]!, { target: { value: "5" } });
    fireEvent.change(target, { target: { value: scenario === "group" ? "3" : "5" } });
    expect(screen.getByText(/Mark entered$/)).toBeVisible();
    expect(screen.queryByLabelText(/Explain why you are keeping this difference/)).toBeNull();
  },
);
it("checks all missing parts in a group report and reopens it when a part is cleared", async () => {
  await resumeReview("missing", "group-report");
  const [a, b] = screen.getAllByLabelText(/ marks$/);
  fireEvent.change(b!, { target: { value: "3" } });
  expect(screen.getByText(/Enter a mark$/)).toBeVisible();
  fireEvent.change(a!, { target: { value: "2" } });
  expect(screen.getByText(/Mark entered$/)).toBeVisible();
  fireEvent.change(a!, { target: { value: "3" } });
  expect(screen.getByText(/do not add up to the printed total/)).toBeVisible();
  expect(screen.getByLabelText(/Explain why you are keeping this difference/)).toBeVisible();
  fireEvent.change(b!, { target: { value: "" } });
  expect(screen.getByText(/Enter a mark$/)).toBeVisible();
});
it("reopens a total explanation when the sibling allocation changes", async () => {
  await resumeReview("missing", "group");
  const [a, b] = screen.getAllByLabelText(/ marks$/);
  fireEvent.change(b!, { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText(/Explain why you are keeping this difference/), {
    target: { value: "Reviewed total of 6." },
  });
  expect(screen.getByText(/Reviewed$/)).toBeVisible();
  fireEvent.change(a!, { target: { value: "3" } });
  expect(screen.getByText(/Review again after changes/)).toBeVisible();
  click("Confirm note still applies");
  expect(screen.getByText(/Reviewed$/)).toBeVisible();
});
it.each(["delete", "split"] as const)(
  "allows a note after a %s replaces the original part",
  async (scenario) => {
    await resumeReview("missing");
    if (scenario === "delete") {
      fireEvent.click(screen.getByRole("button", { name: /Q1\(a\) actions$/ }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    } else click("Split into parts");
    fireEvent.change(screen.getByLabelText(/Explain why you are keeping this difference/), {
      target: { value: "Revised structure" },
    });
    expect(screen.getByText(/Reviewed$/)).toBeVisible();
    expect(screen.getByText("1 of 1 required check complete")).toBeVisible();
  },
);
it("requires a stale note to be removed or reviewed before saving a changed allocation as complete", async () => {
  await resumeReview("missing", "stale");
  expect(screen.getByDisplayValue("Verified 3 marks")).toBeVisible();
  fireEvent.change(screen.getByLabelText(/ marks$/), { target: { value: "4" } });
  expect(screen.getByText(/Review again after changes/)).toBeVisible();
  expect(screen.getByText("0 of 1 required check complete")).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Review note \(optional\)/), { target: { value: "" } });
  expect(screen.getByText(/Mark entered$/)).toBeVisible();
  click("Save plan");
  await screen.findByRole("button", { name: "Confirm plan" });
  expect(body(writes()[0]!)).toMatchObject({ reviewDecisions: [] });
});
it("saves a new title together with unsaved notes on the whole paper", async () => {
  await resumeReview("needs-notes");
  const explanation = screen.getByLabelText(/Explain why you are keeping this difference/);
  fireEvent.change(explanation, { target: { value: "Checked the total." } });
  change("Title", "Solid geometry");
  click("Save plan");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const sent = body(writes()[0]!);
  expect(sent.workingDraft.title).toBe("Solid geometry");
  expect(sent.reviewDecisions).toEqual([
    expect.objectContaining({
      note: "Checked the total.",
      contextFingerprint: computeExamBlueprintFindingContextFingerprint(
        sent.workingDraft,
        sent.workingDraft.id,
      ),
    }),
  ]);
});
it.each([
  ["a blank", "   ", "Enter a title."],
  ["an over-length", "S".repeat(2001), "Shorten the title to 2,000 characters or fewer."],
])("reports %s title at the field instead of starting a save", async (_, value, message) => {
  await resumeReview("needs-notes");
  const title = screen.getByLabelText("Title");
  expect(title).toHaveAttribute("aria-invalid", "false");
  change("Title", value);
  screen.getByRole("button", { name: "Save plan" }).focus();
  click("Save plan");
  expect(title).toHaveFocus();
  expect(title).toHaveAttribute("aria-invalid", "true");
  expect(title).toHaveAccessibleDescription(message);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(writes()).toHaveLength(0);

  change("Title", "S".repeat(2000));
  expect(title).toHaveAttribute("aria-invalid", "false");
  expect(screen.queryByText(message)).toBeNull();
  click("Save plan");
  await waitFor(() => expect(writes()).toHaveLength(1));
});
it("leaves notes about an older structure out of the save and asks for another check", async () => {
  await resumeReview("needs-notes");
  const checkboxes = () => screen.getAllByRole("checkbox");
  const explanation = () => screen.getByLabelText(/Explain why you are keeping this difference/);
  fireEvent.click(checkboxes()[2]!);
  fireEvent.click(screen.getAllByRole("button", { name: "Add optional note" })[2]!);
  fireEvent.change(screen.getByLabelText("Review note (optional)"), {
    target: { value: "Follows the second rule." },
  });
  fireEvent.change(screen.getByLabelText(/ marks$/), { target: { value: "4" } });
  fireEvent.change(explanation(), { target: { value: "Total is 4." } });
  expect(screen.getByText(/Review again after changes/)).toBeVisible();
  click("Save plan");

  const notice = "check those notes again";
  expect(await screen.findByText(new RegExp(notice))).toBeVisible();
  expect(body(writes()[0]!).reviewDecisions).toEqual([
    expect.objectContaining({ note: "Total is 4." }),
  ]);
  expect(screen.getByDisplayValue("Follows the second rule.")).toBeVisible();
  await waitFor(() => expect(checkboxes()[2]).toHaveFocus());

  fireEvent.click(checkboxes()[2]!);
  click("Save plan");
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(body(writes()[1]!).reviewDecisions.map(({ note }: { note: string }) => note)).toEqual([
    "Follows the second rule.",
    "Total is 4.",
  ]);
});
it.each(["live-gemini", "doubt"] as const)(
  "uses the server classification for %s even with identical wording",
  async (scenario) => {
    await resumeReview("missing", scenario);
    fireEvent.change(screen.getByLabelText(/ marks$/), { target: { value: "5" } });
    expect(
      screen.getByText(scenario === "doubt" ? /Needs review$/ : /Mark entered$/),
    ).toBeVisible();
  },
);
it.each(["needs-notes", "saved-notes"] as const)(
  "shows all judgment findings and their notes when reopening a plan with %s",
  async (mode) => {
    await resumeReview(mode);
    const saved = mode === "saved-notes";
    expect(screen.getByLabelText(/ marks$/)).toHaveValue("5");
    expect(screen.getByText(`${saved ? 4 : 0} of 4 required checks complete`)).toBeVisible();
    expect(screen.getAllByText(saved ? /Reviewed$/ : /Needs review$/)).toHaveLength(4);
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(3);
    for (const checkbox of checkboxes) expect(checkbox).toHaveProperty("checked", saved);
    const explanation = screen.getByLabelText(/Explain why you are keeping this difference/);
    expect(explanation).toHaveValue(saved ? "Checked the printed paper." : "");
    if (saved) {
      expect(screen.getAllByDisplayValue("Checked the printed paper.")).toHaveLength(4);
    }
    expect(screen.getByRole("button", { name: "Confirm plan" })).toHaveProperty("disabled", !saved);
  },
);

it.each([["Functions Test 2.DOCX", "Functions Test 2"]])(
  "suggests a readable exam title and keeps the source name %s visible",
  async (fileName, title) => {
    sourceFile = { fileName, format: fileName.endsWith(".pdf") ? "pdf" : "docx" };
    open("/exams/new?source=" + source);
    await screen.findByLabelText("Remove " + fileName);
    expect(screen.getByLabelText("Title")).toHaveValue(title);
  },
);
it("adds literal code to an exam, undoes removal and saves question and marking blocks", async () => {
  open();
  fireEvent.click(await screen.findByLabelText("Marking scheme"));
  const text = '\n\t<item a="&">]]> \'\n\n</item>  \n';
  for (const label of ["Question 1", "Question 1 model answer", "Question 1 marking guidance"]) {
    click("Add code block to " + label);
    const field = screen.getByLabelText(label + " code block 1");
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: text } });
  }
  click("Remove Question 1 code block 1");
  expect(screen.queryByLabelText("Question 1 code block 1")).toBeNull();
  click("Undo");
  expect(screen.getByLabelText("Question 1 code block 1")).toHaveValue(text);
  click("Save");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const leaf = body(writes()[0]!).sections[0].items[0];
  for (const field of [leaf.prompt, leaf.marking.modelAnswer, leaf.marking.guidance])
    expect(field.blocks[1]).toEqual({ type: "codeBlock", text });
});

it("sends the selected sources and exact same plan and request after a lost response, then assigns the course", async () => {
  let failed = false;
  handle = (path) => {
    if (path === "/exams/generate" && !failed) {
      failed = true;
      throw new Error("Disconnected");
    }
    return undefined;
  };
  await compose();
  change("Title", "Calculus");
  change("Course code", "MA 301");
  click("Remove section 2");
  change("Questions in section 1", "65");
  expect(screen.getByText(/at most 64 questions/)).toBeVisible();
  change("Questions in section 1", "3");
  change("Section 1 answering rule", "2");
  change("Section 1 cognitive level", "analyze");
  change("Section 1 difficulty", "hard");
  click("Even out marks");
  change("Section 1 parts", "0");
  fireEvent.click(screen.getByText("Paper format", { exact: true }));
  change("Preset", "formal-examination");
  click("Generate 3 questions");
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByLabelText("Exam title")).toHaveValue("Calculus");
  const sent = calls("/generate").map(body);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  const request = GenerateExamAssessmentRequestSchema.parse(sent[0]);
  expect(request.requestId).toBeTruthy();
  expect(request.instructionalReferences).toEqual([{ documentId: source }]);
  expect(request.plan?.presentationProfile).toMatchObject({
    paperStyle: "formal-examination",
    continuousNumbering: true,
  });
  expect(request.plan?.sections[0]).toMatchObject({
    answeringPolicy: { mode: "choose", requiredCount: 2 },
    items: Array(3).fill({
      kind: "question",
      marksHundredths: 5000,
      difficulty: "hard",
      cognitiveLevel: "analyze",
    }),
  });
  expect(screen.getByLabelText("Course")).toHaveValue("MA 301");
});
it("retries a blank paper with the same document and item IDs", async () => {
  handle = (_path, method) => {
    if (method === "PUT" && writes().length === 1) throw new Error("Lost save response");
  };
  open("/exams/new");
  fireEvent.click(screen.getByText("Paper format", { exact: true }));
  change("Preset", "objective-test");
  click("Start with a blank exam");
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByLabelText("Exam title")).toHaveValue("Untitled exam");
  expect(body(writes()[0]!).sections[0].items).toHaveLength(1);
  expect(body(writes()[0]!).presentationProfile).toMatchObject({
    paperStyle: "objective-test",
    continuousNumbering: true,
  });
  expect(writes().map(body)).toEqual([body(writes()[0]!), body(writes()[0]!)]);
});
it.each(["offline", "scan with marks table", "lost extraction", "lost exam", "failed draft save"])(
  "keeps nested parts and decisions while reviewing and confirming a past paper (%s)",
  async (scenario) => {
    const lostExtraction = scenario === "lost extraction";
    if (scenario === "lost exam") {
      planServer();
      const serve = handle;
      handle = (path, method, input) => {
        if (path.startsWith("/exams/generation/capabilities"))
          return json({
            defaultMode: "mock",
            liveEnabled: true,
            liveAvailable: true,
            requiresExternalDisclosure: true,
            selectionAuthorization: { authorized: true },
          });
        if (path.endsWith("/generate")) return new Response("?");
        if (path.endsWith("/generate/recover"))
          return json({
            ...generated,
            mode: "live-gemini",
            summary: { ...generated.summary, isMockGenerated: false },
          });
        return serve(path, method, input);
      };
      open("/exams/new?source=" + source);
      await screen.findByLabelText("Remove Functions.pdf");
      await extractPlan();
      click("Confirm plan");
      await screen.findByText("Confirmed plan");
      fireEvent.click(await screen.findByRole("button", { name: "Generate 1 question" }));
      fireEvent.click(await screen.findByText("Allow and continue"));
      await screen.findByLabelText("Exam title");
      expect(calls("/generate")).toHaveLength(1);
      expect(body(calls("/generate")[0]!)).toMatchObject({
        blueprintId,
        instructionalReferences: [{ documentId: source }],
      });
      expect(calls("/generate/recover").map(body)).toEqual([
        {
          blueprintId,
          instructionalReferences: [{ documentId: source }],
          requestId: body(calls("/generate")[0]!).requestId,
        },
      ]);
      return;
    }
    const failedDraftSave = scenario === "failed draft save";
    let draftSaves = 0;
    const targetId = uid(),
      draftId = uid(),
      now = new Date().toISOString();
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: uid(),
      title: "Calculus",
      presentationProfile: { confidentialityLabel: "SULIT" },
      structuralSourceReferences: [{ documentId: past }],
      sections: [
        {
          id: uid(),
          title: "Short answers",
          answeringPolicy: { mode: "all" },
          items: [
            {
              kind: "group",
              id: uid(),
              children: [
                { kind: "group", id: uid(), children: [{ kind: "question", id: targetId }] },
              ],
            },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "INVALID_MARKS",
          severity: "blocking",
          targetId,
          message: "Check the printed marks.",
        },
      ],
    });
    const draft = {
      id: draftId,
      sourceDocumentId: past,
      sourceFileName: "Final.pdf",
      extractionMode: "offline",
      revision: 1,
      originalCandidate: candidate,
      workingDraft: createWorkingDraftFromCandidate(candidate),
      reviewDecisions: [] as unknown[],
      createdAt: now,
      updatedAt: now,
    };
    const eligibility = {
      eligible: false,
      structuralValid: false,
      marksDeterminate: false,
      offeredMarksHundredths: null,
      requiredMarksHundredths: null,
      mandatoryBlockingCount: 1,
      resolvedBlockingCount: 0,
      outdatedBlockingCount: 0,
      warningCount: 0,
      reviewedWarningCount: 0,
      isCurrentRevisionConfirmed: false,
      blockers: [],
    };
    const meta = {
      draftId,
      blueprintId,
      draftRevision: 2,
      originalCandidateId: candidate.id,
      sourceDocumentId: past,
      sourceFileName: "Final.pdf",
      confirmedAt: now,
      offeredMarksHundredths: 200,
      requiredMarksHundredths: 200,
    };
    handle = (path, method, input) => {
      if (scenario === "scan with marks table" && path === "/sources") {
        return json({
          sources: [source, past].map((id) => ({
            id,
            format: "pdf",
            status: "ready",
            fileName: id === past ? "Final.pdf" : "Functions.pdf",
            segmentCount: 1,
            warningCount: 0,
            retainedVisualCount: id === past ? 1 : 0,
            unresolvedVisualCount: 0,
            generationEligible: id !== past,
          })),
        });
      }
      if (path.includes("/blueprint-extraction/capabilities"))
        return json({
          defaultMode: "offline",
          aiAssistEnabled: lostExtraction || failedDraftSave,
          aiAssistAvailable: failedDraftSave || (lostExtraction && !calls("/extract").length),
          requiresExternalDisclosure: true,
        });
      if (path.endsWith("/extract") && lostExtraction && !calls("/recover").length)
        throw new Error("Disconnected");
      if (path.endsWith("/blueprint-candidates/recover")) {
        if (lostExtraction && calls("/recover").length === 1) return conflict();
        return json({
          mode: "live-gemini",
          candidate,
          stagedCandidateId: candidate.id,
          recovered: true,
        });
      }
      if (path.endsWith("/extract"))
        return json(
          failedDraftSave
            ? { mode: "live-gemini", candidate, stagedCandidateId: candidate.id }
            : { mode: "offline", candidate },
        );
      if (path.endsWith("/blueprint-drafts") && method === "POST") {
        if (failedDraftSave && ++draftSaves === 1) return conflict();
        draft.workingDraft.title = (input as { title: string }).title;
        return json({ draft, eligibility, confirmations: [] });
      }
      if (path.endsWith(draftId) && method === "PUT") {
        const saved = SaveExamBlueprintDraftRequestSchema.parse(input);
        draft.revision++;
        draft.workingDraft = saved.workingDraft;
        draft.reviewDecisions = saved.reviewDecisions.map((x) => ({
          ...x,
          decidedAt: now,
          findingIndex: 0,
        }));
        Object.assign(eligibility, {
          eligible: true,
          structuralValid: true,
          marksDeterminate: true,
          resolvedBlockingCount: 1,
          offeredMarksHundredths: 200,
          requiredMarksHundredths: 200,
        });
        return json({ draft, eligibility, confirmations: [] });
      }
      if (path.endsWith("/confirm")) {
        const blueprint = {
          id: blueprintId,
          title: "Calculus",
          structuralSourceReferences: candidate.structuralSourceReferences,
          sections: [
            {
              ...candidate.sections[0],
              items: [
                {
                  kind: "group",
                  id: uid(),
                  children: [
                    {
                      kind: "group",
                      id: uid(),
                      children: [{ kind: "question", id: targetId, marksHundredths: 200 }],
                    },
                  ],
                },
              ],
            },
          ],
        };
        return json({
          draft,
          eligibility: { ...eligibility, isCurrentRevisionConfirmed: true, eligible: false },
          confirmations: [{ ...meta, title: "Calculus", sectionCount: 1, leafCount: 1 }],
          confirmation: {
            ...meta,
            blueprint,
            originalCandidate: candidate,
            reviewDecisionsSnapshot: [],
          },
        });
      }
      return undefined;
    };
    const composerPath = "/exams/new?source=" + source;
    const composerKey = uid();
    const composer = open(composerPath, composerKey);
    await screen.findByLabelText("Remove Functions.pdf");
    expect(screen.getByRole("option", { name: /Functions.pdf/ })).toBeDisabled();
    change("Title", "Calculus");
    if (scenario === "scan with marks table") {
      expect(screen.getByRole("option", { name: "Final.pdf" })).toBeEnabled();
      click("Add sources");
      expect(
        within(screen.getByRole("dialog")).queryByRole("checkbox", { name: /Final.pdf/ }),
      ).toBeNull();
      click("Cancel");
    }
    change("Past paper for structure (optional)", past);
    click("Add sources");
    const picker = within(screen.getByRole("dialog"));
    expect(picker.queryByRole("checkbox", { name: /Final.pdf/ })).toBeNull();
    fireEvent.click(picker.getByRole("button", { name: /Use selected/ }));
    expect(screen.queryByLabelText("Remove Final.pdf")).toBeNull();
    click("Extract structure");
    if (lostExtraction) {
      fireEvent.click(await screen.findByText("Allow and continue"));
      await screen.findByRole("dialog").then(async (d) => within(d).findByRole("alert"));
      click("Cancel");
      click("Extract structure");
      await waitFor(() => expect(calls("/recover")).toHaveLength(2));
      expect(calls("/extract")).toHaveLength(1);
      expect(calls("/recover").map(body)).toEqual(
        Array(2).fill({ documentId: past, requestId: body(calls("/extract")[0]!).requestId }),
      );
      await screen.findByText("Check the printed marks.");
      return;
    }
    if (failedDraftSave) {
      fireEvent.click(await screen.findByText("Allow and continue"));
      await screen.findByText("This paper is protected.");
      composer.unmount();
      open(composerPath, composerKey);
      await screen.findByRole("option", { name: /Final.pdf/ });
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Extract structure" })).toBeEnabled(),
      );
      click("Extract structure");
      await waitFor(() =>
        expect(calls("/recover").map(body)).toEqual([
          { documentId: past, requestId: body(calls("/extract")[0]!).requestId },
        ]),
      );
      await screen.findByText("Check the printed marks.");
      expect(calls("/extract")).toHaveLength(1);
      expect(draftSaves).toBe(2);
      expect(
        Object.keys(sessionStorage).some((key) =>
          key.endsWith(composerKey + ":/exams/new:pendingExtraction:" + past),
        ),
      ).toBe(false);
      return;
    }
    await screen.findByText("Check the printed marks.");
    if (scenario === "scan with marks table") {
      expect(calls("/extract").map(body)).toEqual([expect.objectContaining({ documentId: past })]);
      return;
    }
    expect(screen.getByRole("button", { name: "Confirm plan" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/ marks$/), { target: { value: "2" } });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /I checked this against the past paper and confirm it is correct/,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add optional note" }));
    fireEvent.change(screen.getByLabelText("Review note (optional)"), {
      target: { value: "Checked the paper" },
    });
    fireEvent.click(screen.getByText("Paper format", { exact: true }));
    expect(
      screen.getByText("Detected from the past paper. Check it before confirming."),
    ).toBeVisible();
    expect(screen.getByLabelText("Confidentiality label")).toHaveValue("SULIT");
    change("Mark style", "fraction-total");
    click("Save plan");
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm plan" })).toBeEnabled());
    expect(body(writes()[0]!)).toMatchObject({
      expectedRevision: 1,
      reviewDecisions: [{ status: "resolved", note: "Checked the paper" }],
      workingDraft: {
        presentationProfile: { markNotation: "fraction-total", confidentialityLabel: "SULIT" },
        sections: [{ items: [{ children: [{ children: [{ id: targetId, rawMarks: "2" }] }] }] }],
      },
    });
    click("Confirm plan");
    await screen.findByText("Confirmed plan");
    expect(screen.getByText(/Standard · \(10\/100\) · English · SULIT/)).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "Generate 1 question" }));
    await screen.findByLabelText("Exam title");
    expect(body(calls("/generate")[0]!)).toMatchObject({
      blueprintId,
      instructionalReferences: [{ documentId: source }],
    });
  },
);
it("supports nested parts and undo, and links to incomplete marking points", async () => {
  open();
  await screen.findByLabelText("Exam title");
  click("Question 1 actions");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Convert to parts" }));
  expect(screen.getByLabelText("Question 1(a)")).toHaveTextContent("Find the derivative.");
  click("Question 1(a) actions");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Convert to parts" }));
  expect(screen.getByLabelText("Question 1(a)(i)")).toHaveTextContent("Find the derivative.");
  click("Undo");
  click("Undo");
  fireEvent.click(screen.getByLabelText("Marking scheme"));
  change("Question 1 marking method", "criteria");
  expect(screen.getByLabelText("Question 1 criterion 1")).toHaveTextContent(
    "Award for the correct power.",
  );
  change("Question 1 marks", "3.25");
  fireEvent.click(screen.getByLabelText("Marking scheme"));
  fireEvent.click(screen.getByText("1 to finish"));
  fireEvent.click(screen.getByText(/has 2 of 3.25/));
  await waitFor(() => expect(screen.getByLabelText("Question 1 criterion 1")).toHaveFocus());
  change("Question 1 criterion 1 marks", "3.25");
  click("Save");
  await screen.findByText("Saved");
  expect(body(writes()[0]!).sections[0].items[0].marking.criteria[0].marksHundredths).toBe(325);
});

it("saves and offers to export an equation inserted on its own line", async () => {
  open();
  await screen.findByLabelText("Exam title");
  const stem = screen.getByLabelText("Question 1");
  stem.focus();
  window.getSelection()!.collapse(stem, stem.childNodes.length);
  fireEvent.keyDown(stem, { altKey: true, key: "=" });
  change("Equation in LaTeX", "\\frac{3}{4} + x^2");
  fireEvent.click(screen.getByRole("checkbox", { name: "Show on its own line" }));
  click("Apply");
  expect(screen.queryByText(/to finish/)).toBeNull();
  click("Export");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("button", { name: "Download" })).toBeEnabled();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  click("Save");
  await screen.findByText("Saved");
  expect(body(writes()[0]!).sections[0].items[0].prompt.blocks).toEqual([
    { type: "paragraph", inlines: [{ type: "text", text: "Find the derivative." }] },
    { type: "blockMath", latex: "\\frac{3}{4} + x^2" },
  ]);
});

it("leaves the first criterion unfinished when converting starter guidance", async () => {
  const starter = { ...q, marking: { ...q.marking, guidance: text(starterText.guidance) } };
  const sections = [{ ...exam.sections[0], items: [starter] }];
  handle = (path) => (path === "/assessments/" + id ? json({ ...exam, sections }) : undefined);
  open();
  await screen.findByLabelText("Exam title");
  fireEvent.click(screen.getByLabelText("Marking scheme"));
  expect(screen.getByLabelText("Question 1 marking guidance")).toBeEmptyDOMElement();
  change("Question 1 marking method", "criteria");
  expect(screen.getByLabelText("Question 1 criterion 1")).toBeEmptyDOMElement();
  expect(screen.getByRole("button", { name: "1 to finish" })).toBeVisible();
  click("Export");
  const dialog = within(screen.getByRole("dialog"));
  expect(
    dialog.getByRole("link", { name: /needs a description for marking point 1/ }),
  ).toBeVisible();
  expect(dialog.getByRole("button", { name: "Download" })).toBeDisabled();
});

it.each([
  ["Question 1", "Question 1", "Question removed"],
  ["Question 1", "Question 1(a)", "Question removed"],
  ["Section A", "Question 1(a)", "Section removed"],
])(
  "restores an edited suggestion when undoing deletion of %s with %s",
  async (target, name, notice) => {
    if (name.endsWith("(a)")) {
      const group = {
        id: uid(),
        kind: "group",
        sourceReferences: [],
        children: [q, { ...q, id: uid() }],
      };
      const sections = [{ ...exam.sections[0], items: [group] }];
      handle = (path) => (path === "/assessments/" + id ? json({ ...exam, sections }) : undefined);
    }
    open();
    render(<Toaster />);
    await screen.findByLabelText("Exam title");
    fireEvent.click(screen.getAllByRole("button", { name: "Rewrite" })[0]!);
    click("Make it easier + Easy");
    await screen.findByRole("button", { name: "Keep" });
    const prompt = screen.getByRole("textbox", { name });
    prompt.textContent = "Find the first derivative.";
    fireEvent.input(prompt);
    expect(screen.getByRole("textbox", { name })).toHaveTextContent("Find the first derivative.");
    click(target + " actions");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(screen.queryByRole("link", { name: "1 suggestion to review" })).toBeNull();
    const removal = screen.getByText(notice);
    fireEvent.click(within(removal.parentElement!).getByRole("button", { name: "Undo" }));
    expect(screen.queryByText(notice)).toBeNull();
    expect(screen.getByRole("textbox", { name })).toHaveTextContent("Find the first derivative.");
    expect(screen.getByRole("link", { name: "1 suggestion to review" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Keep" })).toBeEnabled();
    fireEvent.click(screen.getByTitle("Undo"));
    expect(screen.queryByRole("textbox", { name })).toBeNull();
    fireEvent.click(screen.getByTitle("Undo"));
    expect(screen.getByRole("textbox", { name })).toHaveTextContent("Find the derivative.");
    expect(screen.getByTitle("Undo")).toBeDisabled();
  },
);

it.each(["question", "group", "section"])(
  "drops only removed reviews on %s deletion, including nested parts",
  async (target) => {
    const original = exam.sections[0]!;
    const other = { ...q, id: uid() };
    const sections =
      target === "section"
        ? [original, { ...original, id: uid(), title: "More questions", items: [other] }]
        : [{ ...original, items: [q, other] }];
    handle = (path) => (path === "/assessments/" + id ? json({ ...exam, sections }) : undefined);
    open();
    await screen.findByLabelText("Exam title");
    fireEvent.click(screen.getAllByRole("button", { name: "Rewrite" })[0]!);
    click("Make it easier + Easy");
    await screen.findByRole("button", { name: "Keep" });
    const review = () => screen.queryByRole("link", { name: "1 suggestion to review" });
    expect(review()).toHaveAttribute("href", "/exams/" + id + "?q=" + q.id + "&field=rewrite");
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    if (target === "group") {
      click("Question 1 actions");
      fireEvent.click(screen.getByRole("menuitem", { name: "Convert to parts" }));
      expect(screen.getByText("Unsaved changes")).toBeVisible();
      expect(review()).toBeVisible();
      expect(screen.getByRole("button", { name: "Keep" })).toBeEnabled();
    }
    click(target === "section" ? "Section A actions" : "Question 1 actions");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(review()).toBeNull();
    click("Save");
    await screen.findByText("Saved");
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    click("Undo");
    expect(screen.getAllByRole("button", { name: "Rewrite" })).toHaveLength(
      target === "group" ? 3 : 2,
    );
    expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
  },
);

it("keeps history locked until both exam requests settle and links to the first remaining review", async () => {
  const other = { ...q, id: uid() };
  const original = exam.sections[0]!;
  handle = (path) =>
    path === "/assessments/" + id
      ? json({ ...exam, sections: [{ ...original, items: [q, other] }] })
      : undefined;
  const fallback = fetcher.getMockImplementation()!;
  const requests: ((response: Response) => void)[] = [];
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/rewrite")
      ? new Promise<Response>((resolve) => requests.push(resolve))
      : fallback(url, init),
  );
  open();
  await screen.findByLabelText("Exam title");
  change("Exam title", "New title");
  for (const i of [0, 1]) {
    fireEvent.click(screen.getAllByRole("button", { name: "Rewrite" })[0]!);
    click("Make it harder + Hard");
    await waitFor(() => expect(requests).toHaveLength(i + 1));
  }
  const response = (item: typeof q) =>
    json({
      questionId: item.id,
      provider: "mock",
      modelId: "test",
      originalQuestion: item,
      proposedQuestion: { ...item, prompt: text("New question") },
    });
  requests[1]!(response(other));
  await screen.findByRole("button", { name: "Keep" });
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  fireEvent.keyDown(window, { metaKey: true, key: "z" });
  expect(screen.getByLabelText("Exam title")).toHaveValue("New title");
  requests[0]!(response(q));
  const first = await screen.findByRole("link", { name: "2 suggestions to review" });
  expect(first.getAttribute("href")).toContain("q=" + q.id);
  expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
  click("Question 1 actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(
    screen.getByRole("link", { name: "1 suggestion to review" }).getAttribute("href"),
  ).toContain("q=" + other.id);
  click("Back");
  expect(await screen.findByText("Suggestion waiting")).toBeVisible();
});

it("preserves the current desk scroll on re-render and restores it on returning to the exam", async () => {
  const key = uid();
  const view = open(undefined, key);
  const desk = async () =>
    (await screen.findByLabelText("Exam title")).closest<HTMLElement>(".ex-desk")!;
  const sheet = await desk();
  sheet.scrollTop = 310;
  fireEvent.scroll(sheet);
  // A layout change can move the sheet before the browser dispatches its next scroll event.
  sheet.scrollTop = 850;
  change("Exam title", "Updated exam");
  expect(sheet.scrollTop).toBe(850);
  fireEvent.scroll(sheet);
  view.unmount();
  open(undefined, key);
  expect((await desk()).scrollTop).toBe(850);
});

it("saves first, compares both versions, reverts and only saves a kept rewrite", async () => {
  open();
  await screen.findByLabelText("Exam title");
  change("Exam title", "Weekly test");
  click("Rewrite");
  fireEvent.click(await screen.findByText("Make it harder"));
  await screen.findByText("Differentiate this function.");
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByRole("radio", { name: "Original" }));
  expect(screen.getByRole("textbox", { name: "Question 1" })).toHaveTextContent(
    "Find the derivative.",
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(screen.getByText("Print preview"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByTitle("Question paper preview")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
  expect(body(calls("/preview")[0]!).assessment.sections[0].items[0].prompt).toEqual(q.prompt);
  fireEvent.click(screen.getByRole("link", { name: /This shows the original/ }));
  click("Revert");
  expect(screen.queryByText("Differentiate this function.")).toBeNull();
  click("Rewrite");
  fireEvent.click(await screen.findByText("Make it easier"));
  fireEvent.click(await screen.findByRole("button", { name: "Keep" }));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(body(writes()[1]!).sections[0].items[0].prompt).toEqual(
    text("Differentiate this function."),
  );
});
it("shows the unsaved paper and scheme in a script-free frame, preserving edits after a protected save", async () => {
  handle = (_, method) => (method === "PUT" ? conflict() : undefined);
  open();
  await screen.findByLabelText("Exam title");
  change("Exam title", "New title");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(screen.getByText("Print preview"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByTitle("Question paper preview")).toHaveAttribute("sandbox", "");
    expect(body(calls("/preview")[0]!)).toMatchObject({
      assessment: { title: "New title" },
      view: "questionPaper",
    });
    fireEvent.click(screen.getByText("Marking scheme"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByTitle("Marking scheme preview")).toHaveAttribute(
      "srcdoc",
      "<h1>markingScheme</h1>",
    );
  } finally {
    vi.useRealTimers();
  }
  expect(writes()).toHaveLength(0);
  click("Export");
  expect(screen.getByText("paperforge-New-title-markingScheme.pdf")).toBeVisible();
  expect(within(screen.getByRole("dialog")).getByText("1 question")).toBeVisible();
  expect(writes()).toHaveLength(0);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Download" }));
  await waitFor(() =>
    expect(screen.getAllByText("This paper is protected.").length).toBeGreaterThan(0),
  );
  expect(calls("/export/pdf")).toHaveLength(0);
  click("Cancel");
  expect(screen.getByLabelText("Document title")).toHaveValue("New title");
});
it("previews and saves an exam format through the editor and can undo the saved change", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => {
      open("/exams/" + id + "?view=preview");
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByTitle("Question paper preview")).toBeVisible();
    expect(body(calls("/preview")[0]!).assessment).not.toHaveProperty("presentationProfile");
    click("Paper format");
    change("Confidentiality label", "S");
    change("Confidentiality label", "SULIT");
    await act(async () => vi.advanceTimersByTimeAsync(249));
    expect(calls("/preview")).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(calls("/preview")).toHaveLength(2);
    expect(body(calls("/preview")[1]!).assessment.presentationProfile.confidentialityLabel).toBe(
      "SULIT",
    );
  } finally {
    vi.useRealTimers();
  }
  click("Save");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(body(writes()[0]!).presentationProfile.confidentialityLabel).toBe("SULIT");
  click("Undo");
  expect(screen.getByLabelText("Confidentiality label")).toHaveValue("");
});
async function sentPlan() {
  fireEvent.click(screen.getByRole("button", { name: /^Generate \d+ question/ }));
  await waitFor(() => expect(calls("/exams/generate")).toHaveLength(1));
  return GenerateExamAssessmentRequestSchema.parse(body(calls("/exams/generate")[0]!)).plan!;
}
it("splits 20-mark questions into parts by default and balances difficulty by marks", async () => {
  await compose();
  expect(screen.getByLabelText("Section 1 parts")).toHaveValue("0");
  expect(screen.getByLabelText("Section 2 parts")).toHaveValue("3");
  expect(screen.getByText("(a) 6 · (b) 7 · (c) 7")).toBeVisible();
  const [short, long] = (await sentPlan()).sections;
  expect(short!.items).toHaveLength(8);
  for (const item of short!.items) {
    expect(item).toMatchObject({ kind: "question", marksHundredths: 500 });
    expect(item).not.toMatchObject({ difficulty: "hard" });
  }
  expect(long!.items).toHaveLength(3);
  for (const item of long!.items) {
    if (item.kind !== "group") throw new Error("Expected parts.");
    expect(item.children.map((c) => c.kind === "question" && c.marksHundredths)).toEqual([
      600, 700, 700,
    ]);
    for (const child of item.children) expect(child).not.toMatchObject({ difficulty: "easy" });
  }
});
it.each([
  { fixed: "easy", forbidden: "hard", shortCount: "5", longMarks: "20" },
  { fixed: "hard", forbidden: "easy", shortCount: "1", longMarks: "24" },
] as const)(
  "keeps Balanced questions compatible with fixed difficulty when the 1-mark questions are $fixed",
  async ({ fixed, forbidden, shortCount, longMarks }) => {
    await compose();
    change("Questions in section 1", "2");
    change("Questions in section 2", "1");
    change("Marks each in section 2", longMarks);
    change("Section 2 difficulty", "easy");
    click("Add section");
    change("Marks each in section 3", "1");
    change("Questions in section 3", shortCount);
    change("Section 3 difficulty", fixed);
    change("Total marks", "35");

    const [balanced, long, short] = (await sentPlan()).sections;
    expect(balanced!.items).toHaveLength(2);
    for (const item of balanced!.items) {
      expect(item).toMatchObject({ kind: "question", marksHundredths: 500 });
      expect(item).not.toMatchObject({ difficulty: forbidden });
    }
    expect(long!.items[0]).toMatchObject({
      kind: "group",
      children: [{ difficulty: "easy" }, { difficulty: "easy" }, { difficulty: "easy" }],
    });
    expect(short!.items[0]).toMatchObject({ kind: "question", difficulty: fixed });
  },
);
it("keeps part marks equal to the question through edits, fractions and a single question", async () => {
  await compose();
  click("Remove section 1");
  change("Questions in section 1", "1");
  change("Section 1 part (a) marks", "2.5");
  change("Section 1 part (c) marks", "10.25");
  expect(screen.getByLabelText("Marks each in section 1")).toHaveValue("19.75");
  change("Section 1 part (b) marks", "");
  expect(screen.getByText(/Complete each section/)).toBeVisible();
  change("Section 1 part (b) marks", "7.25");
  expect(screen.getByLabelText("Marks each in section 1")).toHaveValue("20");
  change("Section 1 parts", "4");
  expect(screen.getByText("(a) 5 · (b) 5 · (c) 5 · (d) 5")).toBeVisible();
  change("Section 1 parts", "0");
  expect(screen.queryByLabelText("Section 1 part (a) marks")).toBeNull();
  change("Marks each in section 1", "30");
  expect(screen.getByLabelText("Section 1 parts")).toHaveValue("0");
  change("Section 1 parts", "3");
  change("Marks each in section 1", "7.5");
  expect(screen.getByText("(a) 2.5 · (b) 2.5 · (c) 2.5")).toBeVisible();
  change("Section 1 part (a) marks", "1.25");
  click("Use 6.25 marks");
  const [item] = (await sentPlan()).sections[0]!.items;
  expect(item).toMatchObject({
    kind: "group",
    children: [{ marksHundredths: 125 }, { marksHundredths: 250 }, { marksHundredths: 250 }],
  });
});
it("preserves uneven totals across questions when retyping a part's original marks", async () => {
  await compose();
  click("Remove section 1");
  change("Questions in section 1", "3");
  change("Total marks", "100");
  click("Even out marks");
  const label = "Section 1 part (a) marks";
  const original = "11.11";
  expect(screen.getByLabelText(label)).toHaveValue(original);
  change(label, "");
  const generate = screen.getByRole("button", { name: /^Generate \d+ question/ });
  expect(generate).toBeDisabled();
  for (let length = 1; length <= original.length; length++) {
    change(label, original.slice(0, length));
  }
  expect(generate).toBeEnabled();
  expect(screen.getByText(/100 of 100 marks/)).toBeVisible();
  const plan = await sentPlan();
  const totals = plan.sections[0]!.items.map((item) =>
    item.kind === "group"
      ? item.children.reduce((n, c) => n + (c.kind === "question" ? c.marksHundredths : 0), 0)
      : 0,
  );
  expect(totals).toEqual([3334, 3333, 3333]);
});
it("counts parts toward the question limit", async () => {
  await compose();
  change("Questions in section 2", "19");
  change("Total marks", "420");
  expect(screen.getByText("Choose at most 64 questions, counting each part.")).toBeVisible();
  change("Section 2 parts", "0");
  expect(screen.queryByText(/at most 64 questions/)).toBeNull();
});
it("opens a plan saved before questions had parts", async () => {
  const key = uid(),
    url = "/exams/new?source=" + source;
  const first = open(url, key);
  await screen.findByLabelText("Remove Functions.pdf");
  change("Section 1 name", "Essay");
  first.unmount();
  const saved = Object.keys(sessionStorage).find(
    (name) => name.includes(key) && name.endsWith(":examRows"),
  )!;
  const old = { count: 2, extra: 0, choose: null, difficulty: "balanced" };
  sessionStorage.setItem(
    saved,
    JSON.stringify(
      JSON.stringify([
        { ...old, title: "Essay", each: "10" },
        { ...old, title: "Case study", each: "40" },
      ]),
    ),
  );
  open(url, key);
  expect(screen.getByLabelText("Section 1 name")).toHaveValue("Essay");
  expect(screen.getByLabelText("Section 1 parts")).toHaveValue("0");
  expect(screen.getByLabelText("Section 2 name")).toHaveValue("Case study");
  expect(screen.getByLabelText("Section 2 parts")).toHaveValue("0");
});
it("restores a section plan only for the same history entry", async () => {
  const key = uid(),
    url = "/exams/new?source=" + source;
  const first = open(url, key);
  await screen.findByLabelText("Remove Functions.pdf");
  click("Remove section 1");
  click("Add section");
  expect(screen.getByLabelText("Section 2 name")).not.toHaveValue("Section B");
  change("Total marks", "71");
  click("Even out marks");
  fireEvent.click(screen.getByText("Paper format", { exact: true }));
  change("Preset", "mixed-test");
  first.unmount();
  const second = open(url, key);
  expect(screen.getByLabelText("Total marks")).toHaveValue("71");
  expect(screen.getByText(/71 of 71 marks/)).toBeVisible();
  expect(screen.getByText(/Mixed test · \(10 marks\)/)).toBeVisible();
  second.unmount();
  open(url);
  expect(screen.getByLabelText("Total marks")).toHaveValue("100");
  expect(screen.getByText(/Standard · \[10\] · English/)).toBeVisible();
});
it("restores the hub search and print settings on return", async () => {
  const key = uid(),
    url = "/exams/" + id + "?view=preview";
  const hub = open("/exams", key);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Calculus" } });
  hub.unmount();
  const next = open("/exams", key);
  expect(screen.getByRole("searchbox")).toHaveValue("Calculus");
  next.unmount();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const preview = open(url, key);
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByTitle("Question paper preview")).toBeVisible();
    fireEvent.click(screen.getByText("Marking scheme"));
    click("Zoom to 100%");
    preview.unmount();
    await act(async () => {
      open(url, key);
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByTitle("Marking scheme preview")).toBeVisible();
    expect(screen.getByRole("button", { name: "Fit width" })).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});
it("retries course assignment without generating a second exam", async () => {
  let first = true;
  handle = (_, method) => {
    if (method === "PATCH" && first) {
      first = false;
      throw new Error("Disconnected");
    }
    return undefined;
  };
  await compose();
  change("Course code", "MAT 102");
  click("Generate 11 questions");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("Course")).toHaveValue("MAT 102");
  expect(calls("/generate")).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(2);
});

it("blocks an open exam export on a late rewrite and requires the kept question to save", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let finishRewrite!: (response: Response) => void;
  const rewrite = new Promise<Response>((resolve) => {
    finishRewrite = resolve;
  });
  fetcher.mockImplementation((url, init) =>
    String(url).endsWith("/rewrite") ? rewrite : fallback(url, init),
  );
  open();
  await screen.findByLabelText("Exam title");
  click("Rewrite");
  click("Make it harder + Hard");
  await waitFor(() => expect(calls("/rewrite")).toHaveLength(1));
  click("Export");
  finishRewrite(await fallback("/api/v1/exams/test/rewrite"));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByRole("button", { name: "Download" })).toBeDisabled();
  fireEvent.click(dialog.getByRole("link", { name: /rewrite waiting/i }));
  handle = (_path, method) => (method === "PUT" ? conflict() : undefined);
  click("Keep");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(screen.getByRole("button", { name: "Export" })).toBeEnabled());
  click("Export");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Download" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This paper is protected.");
  expect(writes().map(body)).toEqual([body(writes()[0]!), body(writes()[0]!)]);
});

it.each([
  [422, true],
  [503, false],
])("offers offline extraction when live reading fails with %i: %s", async (status, offered) => {
  handle = (path, _method, input) => {
    if (path.includes("/blueprint-extraction/capabilities"))
      return json({
        defaultMode: "offline",
        aiAssistEnabled: true,
        aiAssistAvailable: true,
        requiresExternalDisclosure: true,
      });
    if (path.endsWith("/extract") && (input as { mode: string }).mode !== "offline")
      return Response.json(
        { error: { code: "HTTP_ERROR", message: "This paper could not be read." } },
        { status },
      );
    return undefined;
  };
  await compose();
  change("Past paper for structure (optional)", past);
  click("Extract structure");
  fireEvent.click(await screen.findByText("Allow and continue"));
  expect(await screen.findByRole("alert")).toHaveTextContent("This paper could not be read.");
  expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  if (!offered) {
    expect(screen.queryByRole("button", { name: "Try offline extraction" })).toBeNull();
    return;
  }
  click("Try offline extraction");
  await waitFor(() => expect(calls("/extract")).toHaveLength(2));
  expect(body(calls("/extract")[1]!)).toEqual({ documentId: past, mode: "offline" });
});

/** Extracts a plan with every mark printed. `stored` is the title an older server saved. */
function planServer(stored?: string) {
  const now = "2026-01-01T00:00:00.000Z";
  const candidate = ExamBlueprintCandidateSchema.parse({
    id: uid(),
    title: "SYN101 Synthetic Methods Final",
    structuralSourceReferences: [{ documentId: past }],
    sections: [
      {
        id: uid(),
        title: "Section A",
        answeringPolicy: { mode: "all" },
        items: [{ id: uid(), kind: "question", marksHundredths: 500 }],
      },
    ],
    extractionIssues: [],
  });
  const totals = { offeredMarksHundredths: 500, requiredMarksHundredths: 500 };
  const draft = {
    id: uid(),
    sourceDocumentId: past,
    sourceFileName: "SYN101 paper.pdf",
    extractionMode: "offline",
    revision: 1,
    originalCandidate: candidate,
    workingDraft: createWorkingDraftFromCandidate(candidate),
    reviewDecisions: [],
    createdAt: now,
    updatedAt: now,
  };
  let created = false;
  let confirmed = false;
  const meta = () => ({
    ...totals,
    draftId: draft.id,
    blueprintId,
    draftRevision: draft.revision,
    originalCandidateId: candidate.id,
    sourceDocumentId: past,
    sourceFileName: draft.sourceFileName,
    confirmedAt: now,
  });
  const detail = () => ({
    draft,
    eligibility: {
      ...totals,
      eligible: !confirmed,
      structuralValid: true,
      marksDeterminate: true,
      mandatoryBlockingCount: 0,
      resolvedBlockingCount: 0,
      outdatedBlockingCount: 0,
      warningCount: 0,
      reviewedWarningCount: 0,
      isCurrentRevisionConfirmed: confirmed,
      blockers: [],
    },
    confirmations: confirmed
      ? [{ ...meta(), title: draft.workingDraft.title, sectionCount: 1, leafCount: 1 }]
      : [],
  });
  const summary = () => ({
    id: draft.id,
    sourceDocumentId: past,
    sourceFileName: draft.sourceFileName,
    title: draft.workingDraft.title,
    extractionMode: "offline",
    revision: draft.revision,
    blockingFindingCount: 0,
    unresolvedBlockingCount: 0,
    warningCount: 0,
    confirmationCount: Number(confirmed),
    isCurrentRevisionConfirmed: confirmed,
    isEligibleForConfirmation: !confirmed,
    createdAt: now,
    updatedAt: now,
  });
  handle = (path, method, input) => {
    if (path.includes("/blueprint-extraction/capabilities"))
      return json({
        defaultMode: "offline",
        aiAssistEnabled: false,
        aiAssistAvailable: false,
        requiresExternalDisclosure: true,
      });
    if (path.endsWith("/extract")) return json({ mode: "offline", candidate });
    if (path.endsWith("/blueprint-drafts") && method === "POST") {
      created = true;
      draft.workingDraft.title = stored ?? (input as { title?: string }).title ?? "";
      return json(detail());
    }
    if (path.endsWith("/blueprint-drafts")) return json({ drafts: created ? [summary()] : [] });
    if (path.endsWith("/confirm")) {
      confirmed = true;
      return json({
        ...detail(),
        confirmation: {
          ...meta(),
          blueprint: {
            id: blueprintId,
            title: draft.workingDraft.title,
            structuralSourceReferences: candidate.structuralSourceReferences,
            sections: candidate.sections,
          },
          originalCandidate: candidate,
          reviewDecisionsSnapshot: [],
        },
      });
    }
    if (path.endsWith("/" + draft.id)) {
      if (method === "PUT") {
        draft.workingDraft = SaveExamBlueprintDraftRequestSchema.parse(input).workingDraft;
        draft.revision++;
        confirmed = false;
      }
      return json(detail());
    }
    return undefined;
  };
  return { draft, summary };
}
/** Serves a confirmed plan for each title and returns their IDs. */
function confirmedPlans(...titles: string[]) {
  const plans = titles.map((title) => {
    const { draft, summary } = planServer(title);
    const serve = handle;
    serve("/exams/blueprint-drafts", "POST", {});
    serve("/exams/blueprint-drafts/" + draft.id + "/confirm", "POST", {});
    return { id: draft.id, summary, serve };
  });
  handle = (path, method, input) =>
    path.endsWith("/blueprint-drafts")
      ? json({ drafts: plans.map((plan) => plan.summary()) })
      : plans.find((plan) => path.includes(plan.id))?.serve(path, method, input);
  return plans.map((plan) => plan.id);
}
async function extractPlan() {
  change("Past paper for structure (optional)", past);
  click("Extract structure");
  await screen.findByRole("heading", { name: "Review exam plan" });
}
async function resumePlan(id: string) {
  await screen.findByLabelText("Resume a saved plan");
  change("Resume a saved plan", id);
  await screen.findByRole("heading", { name: "Review exam plan" });
}
it.each([
  ["a new plan", undefined, "New final"],
  ["a plan saved with the past paper's title", "SYN101 Synthetic Methods Final", "Functions test"],
])("never brings back the past paper's title on resuming %s", async (_, stored, elsewhere) => {
  const { draft } = planServer(stored);
  const composer = open("/exams/new?source=" + source);
  await screen.findByLabelText("Remove Functions.pdf");
  change("Title", "New final");
  await extractPlan();
  expect(screen.getByLabelText("Title")).toHaveValue("New final");
  click("Back to exam setup");
  await resumePlan(draft.id);
  expect(screen.getByLabelText("Title")).toHaveValue("New final");

  // Another visit has only what the server kept.
  composer.unmount();
  await compose();
  await resumePlan(draft.id);
  expect(screen.getByLabelText("Title")).toHaveValue(elsewhere);
});
it("keeps a confirmed plan's suggested title when its sources change", async () => {
  const { draft } = planServer();
  const composer = open("/exams/new?source=" + source);
  await screen.findByLabelText("Remove Functions.pdf");
  await extractPlan();
  change("Section A · Q1 marks", "6");
  click("Save plan");
  await waitFor(() => expect(screen.getByRole("button", { name: "Confirm plan" })).toBeEnabled());
  click("Confirm plan");
  const generate = await screen.findByRole("button", { name: "Generate 1 question" });
  await waitFor(() => expect(generate).toBeEnabled());

  const removeSource = () => {
    click("Remove Functions.pdf");
    expect(screen.queryByLabelText("Remove Functions.pdf")).toBeNull();
    expect(screen.getByLabelText("Title")).toHaveValue("Functions test");
    expect(screen.getByRole("button", { name: "Generate 1 question" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save plan" })).toBeNull();
  };
  removeSource();
  composer.unmount();
  await compose();
  await resumePlan(draft.id);
  removeSource();
});
const examTitle = () => screen.getByLabelText("Title");
it.each(["review", "exam setup"])(
  "keeps a title typed in %s when the same confirmed plan is resumed",
  async (step) => {
    const [plan] = confirmedPlans("Plan A");
    await compose();
    await resumePlan(plan!);
    expect(examTitle()).toHaveValue("Plan A");
    if (step === "review") change("Title", "My own exam");
    click("Back to exam setup");
    if (step === "exam setup") change("Title", "My own exam");
    expect(examTitle()).toHaveValue("My own exam");
    await resumePlan(plan!);
    expect(examTitle()).toHaveValue("My own exam");

    click("Remove Functions.pdf");
    expect(screen.queryByLabelText("Remove Functions.pdf")).toBeNull();
    expect(examTitle()).toHaveValue("My own exam");
  },
);
it("takes each confirmed plan's title until the educator types one", async () => {
  const [a, b] = confirmedPlans("Plan A", "Plan B");
  await compose();
  expect(examTitle()).toHaveValue("Functions test");
  await resumePlan(a!);
  expect(examTitle()).toHaveValue("Plan A");
  expect(screen.getByRole("button", { name: "Generate 1 question" })).toBeVisible();
  click("Back to exam setup");
  await resumePlan(b!);
  expect(examTitle()).toHaveValue("Plan B");
  expect(screen.getByRole("button", { name: "Generate 1 question" })).toBeVisible();
  click("Remove Functions.pdf");
  expect(screen.queryByLabelText("Remove Functions.pdf")).toBeNull();
  expect(examTitle()).toHaveValue("Plan B");

  click("Back to exam setup");
  change("Title", "");
  await resumePlan(a!);
  expect(examTitle()).toHaveValue("Plan A");
});
it("keeps a title typed before any plan is resumed, and through a switch", async () => {
  const [a, b] = confirmedPlans("Plan A", "Plan B");
  await compose();
  change("Title", "My own exam");
  for (const plan of [a!, b!, a!]) {
    await resumePlan(plan);
    expect(examTitle()).toHaveValue("My own exam");
    // The plan is still saved under its own title, so the new one needs a save first.
    expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
    click("Back to exam setup");
  }
});
it("leaves a title saved into one plan behind when another is resumed", async () => {
  const [a, b] = confirmedPlans("Plan A", "Plan B");
  await compose();
  await resumePlan(a!);
  change("Title", "Renamed A");
  click("Save plan");
  await screen.findByRole("button", { name: "Confirm plan" });
  click("Back to exam setup");
  await resumePlan(b!);
  expect(examTitle()).toHaveValue("Plan B");
  click("Back to exam setup");
  await resumePlan(a!);
  expect(examTitle()).toHaveValue("Renamed A");
});
it("still tells a typed title from a plan's after a reload", async () => {
  const [a, b] = confirmedPlans("Plan A", "Plan B");
  const url = "/exams/new?source=" + source;
  const key = uid();
  const visit = async () => {
    const composer = open(url, key);
    await screen.findByLabelText("Resume a saved plan");
    return composer;
  };
  let composer = await visit();
  await resumePlan(a!);
  click("Back to exam setup");
  composer.unmount();

  composer = await visit();
  expect(examTitle()).toHaveValue("Plan A");
  await resumePlan(b!);
  expect(examTitle()).toHaveValue("Plan B");
  change("Title", "My own exam");
  click("Back to exam setup");
  composer.unmount();

  await visit();
  await resumePlan(b!);
  expect(examTitle()).toHaveValue("My own exam");
});
const listSources = (readiness: () => object | undefined) => (path: string) =>
  path === "/sources"
    ? json({
        sources: [source, past].map((id) => ({
          id,
          format: "pdf",
          status: "ready",
          fileName: id === past ? "SYN101 scan.pdf" : "Functions.pdf",
          segmentCount: 1,
          warningCount: 0,
          retainedVisualCount: 0,
          unresolvedVisualCount: 0,
          ...(id === past && { readiness: readiness(), generationEligible: !readiness() }),
        })),
      })
    : undefined;
const unreadable = {
  state: "unusable",
  reasons: [{ code: "unread-pages", severity: "gap", message: "Synthetic page 1 is an image." }],
};
it("marks an unreadable scan and won't offer it as a past paper", async () => {
  handle = listSources(() => unreadable);
  await compose();
  const select = screen.getByLabelText("Past paper for structure (optional)");
  expect(
    within(select).getByRole("option", { name: "SYN101 scan.pdf (no readable text)" }),
  ).toBeDisabled();
  expect(select).toHaveAccessibleDescription(/can't provide a structure\. Upload the scan again/);
});
it("blocks extraction when the chosen past paper turns out to be unreadable", async () => {
  const scan: { readiness?: object } = {};
  handle = listSources(() => scan.readiness);
  await compose();
  change("Past paper for structure (optional)", past);
  expect(screen.getByRole("button", { name: "Extract structure" })).toBeEnabled();
  scan.readiness = unreadable;
  await act(async () => reload());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Extract structure" })).toBeDisabled(),
  );
  expect(
    screen.getByText("This past paper has no readable text. Choose another file."),
  ).toBeVisible();
  expect(calls("/extract")).toHaveLength(0);
});
it("does not offer offline extraction again after it fails", async () => {
  let live = false;
  handle = (path) => {
    if (path.includes("/blueprint-extraction/capabilities"))
      return json({
        defaultMode: "offline",
        aiAssistEnabled: live,
        aiAssistAvailable: live,
        requiresExternalDisclosure: true,
      });
    if (path.endsWith("/extract"))
      return Response.json(
        { error: { code: "HTTP_ERROR", message: "This paper could not be read." } },
        { status: 422 },
      );
    return undefined;
  };
  await compose();
  change("Past paper for structure (optional)", past);
  click("Extract structure");
  expect(await screen.findByRole("alert")).toHaveTextContent("This paper could not be read.");
  expect(calls("/extract").map(body)).toEqual([{ documentId: past, mode: "offline" }]);
  expect(screen.queryByRole("button", { name: "Try offline extraction" })).toBeNull();

  // When AI becomes available and refuses the paper too, offline extraction is an option again.
  live = true;
  click("Retry");
  fireEvent.click(await screen.findByText("Allow and continue"));
  fireEvent.click(await screen.findByRole("button", { name: "Try offline extraction" }));
  await waitFor(() => expect(calls("/extract")).toHaveLength(3));
  await screen.findByRole("alert");
  expect(body(calls("/extract")[2]!)).toEqual({ documentId: past, mode: "offline" });
  expect(screen.queryByRole("button", { name: "Try offline extraction" })).toBeNull();
});

it("requires explicit offline consent after a failed live lookup", async () => {
  handle = (path) => {
    if (path.includes("/blueprint-extraction/capabilities"))
      return json({
        defaultMode: "offline",
        aiAssistEnabled: true,
        aiAssistAvailable: !calls("/extract").length,
        requiresExternalDisclosure: true,
      });
    if (path.endsWith("/extract")) throw new Error("Disconnected");
    if (path.endsWith("/recover"))
      return Response.json(
        { error: { code: "HTTP_ERROR", message: "No saved result." } },
        { status: 404 },
      );
    return undefined;
  };
  await compose();
  change("Past paper for structure (optional)", past);
  click("Extract structure");
  fireEvent.click(await screen.findByText("Allow and continue"));
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText("Extract offline");
  expect(calls("/extract")).toHaveLength(1);
  expect(calls("/recover")).toHaveLength(1);
  click("Extract offline");
  await waitFor(() => expect(calls("/extract")).toHaveLength(2));
  expect(body(calls("/extract")[1]!)).toEqual({ documentId: past, mode: "offline" });
});
it("checks a compatible extraction again on Retry with the original request ID", async () => {
  handle = (path) => {
    if (path.includes("/blueprint-extraction/capabilities"))
      return json({
        defaultMode: "offline",
        aiAssistEnabled: true,
        aiAssistAvailable: true,
        requiresExternalDisclosure: true,
      });
    if (path.startsWith("/exams/generation/capabilities"))
      return json({
        defaultMode: "openai-compatible",
        liveEnabled: false,
        liveAvailable: false,
        requiresExternalDisclosure: true,
      });
    if (path.endsWith("/extract")) return new Response("?");
    if (path.endsWith("/recover")) return conflict();
    return undefined;
  };
  await compose();
  change("Past paper for structure (optional)", past);
  click("Extract structure");
  fireEvent.click(await screen.findByText("Allow and continue"));
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(calls("/recover")).toHaveLength(2));
  expect(calls("/extract")).toHaveLength(1);
  const sent = body(calls("/extract")[0]!);
  expect(sent.mode).toBe("openai-compatible");
  expect(calls("/recover").map(body)).toEqual(
    Array(2).fill({ documentId: past, requestId: sent.requestId }),
  );
});

it("returns from a new exam to the filtered hub after following an export issue", async () => {
  open("/exams?status=draft");
  await screen.findByRole("link", { name: "Calculus" });
  change("Search exams", "Calculus");
  click("New exam");
  click("Start with a blank exam");
  await screen.findByLabelText("Exam title");
  click("Draft");
  expect(screen.getByRole("menuitem", { name: "Ready to export" })).toBeDisabled();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  click("Export");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("button", { name: "Download" })).toBeDisabled();
  expect(dialog.getAllByRole("link", { name: /starter text/ })).toHaveLength(3);
  fireEvent.click(dialog.getByRole("link", { name: /starter text in the prompt/ }));
  click("Back");
  expect(await screen.findByLabelText("Search exams")).toHaveValue("Calculus");
});

it("opens a direct exam despite unrelated list failures and falls back to its hub", async () => {
  handle = (path) => (["/courses", "/sources", "/slides"].includes(path) ? conflict() : undefined);
  open();
  await screen.findByLabelText("Exam title");
  click("Back");
  expect(await screen.findByRole("link", { name: "Calculus" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers Retry instead of not found if the exam list failed", async () => {
  handle = (path) => (path === "/assessments" ? conflict() : undefined);
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("This paper is protected.");
  handle = () => undefined;
  click("Retry");
  expect(await screen.findByLabelText("Exam title")).toHaveValue("Calculus");
});

it("keeps unsaved exam edits visible and editable when the assessment list reload fails", async () => {
  open();
  await screen.findByLabelText("Exam title");
  change("Exam title", "Local calculus edits");
  handle = (path) => (path === "/assessments" ? conflict() : undefined);
  await act(() => reload());
  expect(screen.getByLabelText("Exam title")).toHaveValue("Local calculus edits");
  change("Exam title", "More local edits");
  expect(screen.getByLabelText("Exam title")).toHaveValue("More local edits");
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

it("returns to the dashboard after following the editor's pending suggestion link", async () => {
  render(
    <MemoryRouter initialEntries={["/", { pathname: "/exams/" + id, state: { fromStudio: true } }]}>
      <Routes>
        <Route path="/" element={<h1>Dashboard</h1>} />
        <Route path="/exams/:id" element={<ExamEditor />} />
        <Route path="/exams" element={<ExamHub />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
  click("Make it easier + Easy");
  fireEvent.click(await screen.findByRole("link", { name: "1 suggestion to review" }));
  click("Back");
  expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeVisible();
});

it("cancels a late blank save and hides the new ID even if cleanup fails", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let finish!: () => void;
  let created: (Omit<typeof summary, "updatedAt"> & { updatedAt: string }) | undefined;
  let paper: typeof exam | undefined;
  fetcher.mockImplementation(async (url, init) => {
    if (init?.method === "PUT") {
      paper = JSON.parse(String(init.body)) as typeof exam;
      created = {
        ...summary,
        id: paper.id,
        title: paper.title,
        updatedAt: "2026-12-23T00:00:00.000Z",
      };
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return json(paper);
    }
    if (url === "/api/v1/assessments" && created) return json([summary, created]);
    if (url === "/api/v1/assessments/" + created?.id && init?.method === "GET")
      return documentResponse(paper, created?.updatedAt);
    return fallback(url, init);
  });
  open("/exams");
  await screen.findByRole("link", { name: "Calculus" });
  click("New exam");
  const trigger = screen.getByRole("button", { name: "Start with a blank exam" });
  trigger.focus();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => {
      click("Start with a blank exam");
      trigger.blur();
    });
    expect(screen.getByRole("button", { name: "Start with a blank exam" })).toBeDisabled();
    expect(writes()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(299));
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    click("Cancel");
    expect(writes()[0]![1]?.signal?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
  await act(async () => finish());
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/assessments/" + created!.id,
      expect.objectContaining({ method: "DELETE" }),
    ),
  );
  expect(screen.getByRole("button", { name: "Start with a blank exam" })).toBeVisible();
  expect(trigger).toHaveFocus();
  const user = getWorkspace().userId;
  await act(async () => {
    setWorkspaceUser(null);
    setWorkspaceUser(user);
    await reload();
  });
  click("Back");
  await screen.findByRole("link", { name: "Calculus" });
  expect(screen.queryByRole("link", { name: "Untitled exam" })).toBeNull();
});

it("keeps the origin across preview navigation and remounting the browser router", async () => {
  const original = location.href;
  const state = history.state;
  const app = (
    <BrowserRouter>
      <Routes>
        <Route path="/exams" element={<ExamHub />} />
        <Route path="/exams/:id" element={<ExamEditor />} />
      </Routes>
    </BrowserRouter>
  );
  history.replaceState(null, "", "/exams?status=draft");
  try {
    const view = render(app);
    fireEvent.click(await screen.findByRole("link", { name: "Calculus" }));
    fireEvent.click(await screen.findByText("Print preview"));
    await waitFor(() => expect(location.search).toBe("?view=preview"));
    view.unmount();
    const reloaded = render(app);
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    await screen.findByRole("link", { name: "Calculus" });
    expect(location.search).toBe("?status=draft");
    reloaded.unmount();
  } finally {
    history.replaceState(state, "", original);
  }
});

it("focuses the section title from the paper outline", async () => {
  open();
  const outline = await screen.findByRole("navigation", { name: "Paper outline" });
  fireEvent.click(within(outline).getByRole("button", { name: /Short answers/ }));
  await waitFor(() => expect(screen.getByLabelText(/^Section .+ title$/)).toHaveFocus());
});

it("keeps the wrapping exam title to one line of text", async () => {
  open();
  const title = await screen.findByRole("textbox", { name: "Exam title" });
  expect(title.tagName).toBe("TEXTAREA");
  change("Exam title", "Calculus for engineers\r\nFinal paper");
  expect(title).toHaveValue("Calculus for engineers Final paper");
  title.focus();
  fireEvent.keyDown(title, { key: "Enter" });
  expect(title).not.toHaveFocus();
});

it("places Sources and Rewrite together and shows only difficulty under the exam marks", async () => {
  open();
  const marks = await screen.findByRole("textbox", { name: "Question 1 marks" });
  const score = within(marks.closest('[data-field="score"]')!);
  expect(score.getByText("Medium")).toBeVisible();
  expect(score.queryByText("Apply")).toBeNull();
  expect(score.queryByText(/Cognitive level/)).toBeNull();
  expect(screen.queryByRole("button", { name: /medium|apply/i })).toBeNull();
  const rewrite = screen.getByRole("button", { name: "Rewrite" });
  expect(
    within(rewrite.closest(".ed-item-strip")!).getByRole("button", { name: "Sources (1)" }),
  ).toBeVisible();
  fireEvent.click(rewrite);
  expect(screen.getByLabelText("Cognitive level")).toHaveValue("apply");
});

it("uses the displayed version's sources while comparing an exam rewrite", async () => {
  const fallback = fetcher.getMockImplementation()!;
  let finishRewrite!: (response: Response) => void;
  const rewrite = new Promise<Response>((resolve) => {
    finishRewrite = resolve;
  });
  let finishSource!: (response: Response) => void;
  const suggestedSource = new Promise<Response>((resolve) => {
    finishSource = resolve;
  });
  fetcher.mockImplementation((url, init) => {
    if (String(url).endsWith("/rewrite")) return rewrite;
    if (url === "/api/v1/sources/" + past) return suggestedSource;
    return fallback(url, init);
  });
  open();
  await screen.findByRole("button", { name: "Rewrite" });
  click("Rewrite");
  click("Reword more clearly");
  click("Sources (1)");
  const currentSource = () => within(screen.getByRole("dialog", { name: "Sources" }));
  expect(await currentSource().findByText("Functions.pdf")).toBeVisible();
  finishRewrite(
    json({
      questionId: q.id,
      provider: "mock",
      modelId: "test",
      originalQuestion: q,
      proposedQuestion: { ...q, sourceReferences: [{ documentId: past }] },
    }),
  );
  await screen.findByRole("button", { name: "Keep" });
  expect(currentSource().getByRole("status")).toHaveTextContent("Loading sources");
  expect(currentSource().queryByText("Functions.pdf")).toBeNull();
  finishSource(
    json({
      source: {
        id: past,
        fileName: "Final.pdf",
        format: "pdf",
        status: "ready",
        warnings: [],
        segments: [{ id: uid(), text: "Another function." }],
      },
    }),
  );
  expect(await currentSource().findByText("Final.pdf")).toBeVisible();
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Sources" }), { key: "Escape" });
  fireEvent.click(screen.getByRole("radio", { name: "Original" }));
  click("Sources (1)");
  expect(await currentSource().findByText("Functions.pdf")).toBeVisible();
  expect(currentSource().queryByText("Final.pdf")).toBeNull();
});

it("offers Rewrite on an exam question without difficulty or sources", async () => {
  const item = {
    ...q,
    cognitiveLevel: "apply" as const,
    difficulty: undefined,
    sourceReferences: [],
  };
  handle = (path) =>
    path === "/assessments/" + id
      ? json({ ...exam, sections: [{ ...exam.sections[0], items: [item] }] })
      : undefined;
  open();
  const marks = await screen.findByRole("textbox", { name: "Question 1 marks" });
  const score = within(marks.closest('[data-field="score"]')!);
  expect(score.queryByText(/Difficulty:|Cognitive level:|Apply/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Sources/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Rewrite" })).toBeEnabled();
});

it("targets a level without a preset, clears Any and reveals changed marking while comparing", async () => {
  handle = (path) =>
    path.endsWith("/rewrite")
      ? json({
          questionId: q.id,
          provider: "mock",
          modelId: "test",
          originalQuestion: q,
          proposedQuestion: {
            ...q,
            difficulty: "hard",
            marking: { ...q.marking, modelAnswer: text("A new answer") },
          },
        })
      : undefined;
  open();
  await screen.findByLabelText("Exam title");
  expect(screen.queryByLabelText("Question 1 model answer")).toBeNull();
  click("Rewrite");
  change("Difficulty", "hard");
  change("Cognitive level", "");
  click("Rewrite to match Hard");
  const answer = await screen.findByRole("textbox", { name: "Question 1 model answer" });
  expect(answer).toHaveTextContent("A new answer");
  const suggested = within(answer.closest(".ed-review-layer")!);
  expect(suggested.getByText("Medium → Hard")).toBeVisible();
  expect(suggested.getByText("Difficulty: Medium to Hard")).toBeInTheDocument();
  expect(suggested.queryByText(/Apply/)).toBeNull();
  const reviewBar = within(screen.getByRole("button", { name: "Keep" }).closest(".ed-item-pill")!);
  expect(reviewBar.getByText("Cognitive level: Apply → Any")).toBeVisible();
  expect(reviewBar.getByText("Cognitive level: Apply to Any")).toBeInTheDocument();
  expect(body(calls("/rewrite")[0]!)).toEqual({
    instruction: "Rewrite this question to match the target level.",
    targetDifficulty: "hard",
  });
  answer.textContent = "An edited answer";
  fireEvent.input(answer);
  fireEvent.click(screen.getByRole("radio", { name: "Original" }));
  const original = screen.getByRole("textbox", { name: "Question 1 model answer" });
  const originalLayer = within(original.closest(".ed-review-layer")!);
  expect(originalLayer.getByText("Medium")).toBeVisible();
  expect(originalLayer.queryByText("Apply")).toBeNull();
  expect(originalLayer.queryByText(/→/)).toBeNull();
  expect(original.closest("[inert]")).toBeNull();
  expect(original).toHaveAttribute("aria-readonly", "true");
  expect(screen.getByRole("combobox", { name: "Question 1 marking method" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Question 1 marks" })).toBeDisabled();
  fireEvent.keyDown(original, { key: "=", altKey: true });
  fireEvent.paste(original, { clipboardData: { getData: () => "Overwrite" } });
  expect(screen.queryByRole("dialog", { name: "Equation" })).toBeNull();
  expect(original).toHaveTextContent(/^2x$/);
  fireEvent.click(screen.getByRole("radio", { name: "Suggested" }));
  expect(screen.getByRole("textbox", { name: "Question 1 model answer" })).toHaveTextContent(
    "An edited answer",
  );
  click("Keep");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const saved = body(writes()[0]!).sections[0].items[0];
  expect(saved.difficulty).toBe("hard");
  expect(saved.cognitiveLevel).toBeUndefined();
  expect(saved.marking.modelAnswer).toEqual(text("An edited answer"));
});

it("mentions a cognitive-level-only rewrite in the review controls and preserves it on keep", async () => {
  const start = { ...q, difficulty: "medium" as const, cognitiveLevel: "understand" as const };
  handle = (path) => {
    if (path === "/assessments/" + id)
      return json({ ...exam, sections: [{ ...exam.sections[0], items: [start] }] });
    if (path.endsWith("/rewrite"))
      return json({
        questionId: q.id,
        provider: "mock",
        modelId: "test",
        originalQuestion: start,
        proposedQuestion: { ...start, cognitiveLevel: "apply" },
      });
    return undefined;
  };
  open();
  const marks = await screen.findByRole("textbox", { name: "Question 1 marks" });
  const score = within(marks.closest('[data-field="score"]')!);
  expect(score.getByText("Medium")).toBeVisible();
  expect(score.queryByText("Understand")).toBeNull();
  click("Rewrite");
  change("Cognitive level", "apply");
  click("Rewrite to match Apply");
  const keep = await screen.findByRole("button", { name: "Keep" });
  const reviewBar = within(keep.closest(".ed-item-pill")!);
  expect(reviewBar.getByText("Cognitive level: Understand → Apply")).toBeVisible();
  expect(reviewBar.getByText("Cognitive level: Understand to Apply")).toBeInTheDocument();
  const suggestedScore = within(
    screen.getByRole("textbox", { name: "Question 1 marks" }).closest('[data-field="score"]')!,
  );
  expect(suggestedScore.getByText("Medium")).toBeVisible();
  expect(suggestedScore.queryByText(/Understand|Apply|→/)).toBeNull();
  click("Keep");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const saved = body(writes()[0]!).sections[0].items[0];
  expect(saved.difficulty).toBe("medium");
  expect(saved.cognitiveLevel).toBe("apply");
});

it.each(["Section A", "Question 1", "Question 1(a)"])(
  "restores %s with its content after a title edit",
  async (label) => {
    open();
    render(<Toaster />);
    await screen.findByLabelText("Exam title");
    if (label.endsWith("(a)")) {
      click("Question 1 actions");
      fireEvent.click(screen.getByRole("menuitem", { name: "Convert to parts" }));
    }
    click(label + " actions");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    change("Document title", "New title");
    fireEvent.click(
      within(screen.getByText(/removed$/).parentElement!).getByRole("button", { name: "Undo" }),
    );
    expect(screen.getByLabelText("Document title")).toHaveValue("New title");
    expect(screen.getByLabelText(label.endsWith("(a)") ? label : "Question 1")).toHaveTextContent(
      "Find the derivative.",
    );
  },
);

async function orderedQuestions(sequence: string) {
  const labels = sequence.split("");
  const items = labels.map((label) => ({ ...q, id: uid(), prompt: text(label) }));
  handle = (path) =>
    path === "/assessments/" + id
      ? json({ ...exam, sections: [{ ...exam.sections[0], items }] })
      : undefined;
  open();
  await screen.findByLabelText("Exam title");
  render(<Toaster />);
  function choose(number: number, action: string) {
    click("Question " + number + " actions");
    fireEvent.click(screen.getByRole("menuitem", { name: action }));
  }
  const prompt = (number: number) => screen.getByLabelText("Question " + number);
  return { choose, prompt };
}

const orders = [
  { first: "A", second: "B", undo: 0 },
  { first: "A", second: "B", undo: 1 },
  { first: "C", second: "D", undo: 0 },
  { first: "C", second: "D", undo: 1 },
];
it.each(orders)(
  "restores sibling order after deleting $first then $second, Undo $undo first",
  async ({ first, second, undo }) => {
    const { choose, prompt } = await orderedQuestions("ABCD");
    choose("ABCD".indexOf(first) + 1, "Delete");
    choose("ABCD".replace(first, "").indexOf(second) + 1, "Delete");
    const actions = screen
      .getAllByText("Question removed")
      .map((el) => within(el.parentElement!).getByRole("button", { name: "Undo" }));
    fireEvent.click(actions[undo]!);
    fireEvent.click(actions[1 - undo]!);

    "ABCD".split("").forEach((label, i) => expect(prompt(i + 1)).toHaveTextContent(label));
  },
);

it.each([0, 1])(
  "remembers new siblings when both original anchors vanish, Undo %i first",
  async (first) => {
    const { choose, prompt } = await orderedQuestions("AB");
    choose(1, "Delete");
    choose(1, "Duplicate");
    const appended = prompt(2);
    appended.textContent = "X";
    fireEvent.input(appended);
    choose(1, "Delete");
    const actions = screen
      .getAllByText("Question removed")
      .map((el) => within(el.parentElement!).getByRole("button", { name: "Undo" }));
    fireEvent.click(actions[first]!);
    fireEvent.click(actions[1 - first]!);
    expect(prompt(1)).toHaveTextContent("A");
    expect(prompt(2)).toHaveTextContent("B");
    expect(prompt(3)).toHaveTextContent("X");
  },
);

it("restores a trailing question after adding another sibling", async () => {
  const { choose, prompt } = await orderedQuestions("ABC");
  choose(3, "Delete");
  choose(2, "Duplicate");
  fireEvent.click(
    within(screen.getByText("Question removed").parentElement!).getByRole("button", {
      name: "Undo",
    }),
  );
  expect(prompt(3)).toHaveTextContent("C");
  expect(prompt(4)).toHaveTextContent("B");
});

it("dismisses an orphaned part Undo but preserves both header Undo steps", async () => {
  open();
  render(<Toaster />);
  await screen.findByLabelText("Exam title");
  click("Question 1 actions");
  fireEvent.click(screen.getByRole("menuitem", { name: "Convert to parts" }));
  for (const label of ["Question 1(a)", "Question 1"]) {
    click(label + " actions");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  }
  expect(screen.queryByText("Part removed")).toBeNull();
  expect(screen.getByText("Question removed")).toBeVisible();
  fireEvent.click(screen.getByTitle("Undo"));
  expect(screen.queryByLabelText("Question 1(b)")).toBeNull();
  fireEvent.click(screen.getByTitle("Undo"));
  expect(screen.getByLabelText("Question 1(a)")).toHaveTextContent("Find the derivative.");
  expect(screen.getByLabelText("Question 1(b)")).toBeVisible();
});

it("stops a clean export when another tab changed the exam", async () => {
  open();
  await screen.findByLabelText("Exam title");
  click("Export");
  handle = (path) =>
    path === "/assessments"
      ? json([{ ...summary, updatedAt: "2026-12-23T00:00:00.000Z" }])
      : path === "/assessments/" + id
        ? documentResponse({ ...exam, title: "New exam" }, "2026-12-23T00:00:00.000Z")
        : undefined;
  click("Download");
  expect(await screen.findByText(/changed elsewhere/)).toBeVisible();
  expect(screen.getByText("paperforge-New-exam-questionPaper.pdf")).toBeVisible();
  expect(writes()).toHaveLength(0);
  expect(calls("/export/pdf")).toHaveLength(0);
});

const twoSections = (continuousNumbering?: boolean) => ({
  ...exam,
  ...(continuousNumbering !== undefined && {
    presentationProfile: AssessmentPresentationProfileSchema.parse({ continuousNumbering }),
  }),
  sections: ["Part one", "Part two"].map((title) => ({
    ...exam.sections[0],
    id: uid(),
    title,
    items: [
      { ...q, id: uid() },
      { ...q, id: uid() },
    ],
  })),
});
it("numbers questions the same way in the paper and the outline", async () => {
  const saved = twoSections();
  handle = (path, method) =>
    path === "/assessments/" + id && method === "GET" ? json(saved) : undefined;
  open();
  await screen.findByLabelText("Exam title");
  const outline = () =>
    within(screen.getByRole("navigation", { name: "Paper outline" }))
      .getAllByText(/^\d+\.$/)
      .map((number) => number.textContent);
  const paper = () =>
    screen
      .getAllByRole("textbox", { name: /^Question \d+$/ })
      .map((prompt) => prompt.getAttribute("aria-label"));
  const names = (...numbers: number[]) => numbers.map((n) => `Question ${n}`);
  expect(outline()).toEqual(["1.", "2.", "1.", "2."]);
  expect(paper()).toEqual(names(1, 2, 1, 2));
  click("Paper format");
  fireEvent.click(screen.getByLabelText("Continue question numbers across sections"));
  expect(outline()).toEqual(["1.", "2.", "3.", "4."]);
  expect(paper()).toEqual(names(1, 2, 3, 4));
  // Actions still use the place in the section, not the printed number.
  const last = screen.getByRole("textbox", { name: "Question 4" });
  fireEvent.click(screen.getByRole("button", { name: "Question 3 actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(last).toHaveAccessibleName("Question 3");
  expect(paper()).toEqual(names(1, 2, 3));
});

it("mentions empty header details on export and opens them without blocking", async () => {
  handle = (path) =>
    path === "/assessments"
      ? json([{ ...summary, course: "MA 301" }])
      : path === "/assessments/" + id
        ? json(exam)
        : undefined;
  open();
  await screen.findByLabelText("Exam title");
  click("Export");
  const dialog = within(screen.getByRole("dialog"));
  expect(
    dialog.getByText(/has no institution, academic session, duration, or instructions\./),
  ).toBeVisible();
  expect(dialog.getByRole("button", { name: "Download" })).toBeEnabled();
  fireEvent.click(dialog.getByRole("radio", { name: "Marking scheme PDF" }));
  expect(dialog.getByText(/has no institution, academic session, or duration\./)).toBeVisible();
  fireEvent.click(dialog.getByRole("button", { name: "Add header details" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(screen.getByLabelText("Institution")).toHaveFocus());
  expect(screen.getByLabelText("Course code")).toHaveValue("MA 301");
  for (const field of ["Institution", "Academic session", "Duration", "Instructions"])
    change(field, "Filled in");
  click("Export");
  expect(screen.queryByRole("button", { name: "Add header details" })).toBeNull();
});
