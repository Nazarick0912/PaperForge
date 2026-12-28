import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import {
  ExamBlueprintCandidateSchema,
  SaveExamBlueprintDraftRequestSchema,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  createWorkingDraftFromCandidate,
  type ExamBlueprintCandidate,
  type ExamBlueprintDraftDetailResponse,
} from "@paperforge/shared";
import { Findings, Structure, useReview } from "./Review";

const uid = () => crypto.randomUUID();
const NOW = "2026-06-01T09:00:00.000Z";

function makeDetail(
  candidateInput: Record<string, unknown>,
  options?: {
    withDecisions?: boolean;
    mutateDraft?: (draft: ExamBlueprintDraftDetailResponse["draft"]["workingDraft"]) => void;
  },
): ExamBlueprintDraftDetailResponse {
  const candidate: ExamBlueprintCandidate = ExamBlueprintCandidateSchema.parse(candidateInput);
  const workingDraft = createWorkingDraftFromCandidate(candidate);
  options?.mutateDraft?.(workingDraft);
  const reviewDecisions = options?.withDecisions
    ? candidate.extractionIssues.map((issue, index) => ({
        findingKey: computeExamBlueprintFindingKey(issue, index),
        findingIndex: index,
        status: "resolved" as const,
        note: "Verified against source paper.",
        contextFingerprint: computeExamBlueprintFindingContextFingerprint(
          workingDraft,
          issue.targetId,
        ),
        decidedAt: NOW,
      }))
    : [];
  const blockingCount = candidate.extractionIssues.filter((i) => i.severity === "blocking").length;
  return {
    draft: {
      id: candidate.id,
      sourceDocumentId: uid(),
      sourceFileName: "synthetic-structure.pdf",
      extractionMode: "offline",
      revision: 1,
      originalCandidate: candidate,
      workingDraft,
      reviewDecisions,
      createdAt: NOW,
      updatedAt: NOW,
    },
    eligibility: {
      eligible: false,
      structuralValid: false,
      marksDeterminate: false,
      offeredMarksHundredths: null,
      requiredMarksHundredths: null,
      mandatoryBlockingCount: blockingCount,
      resolvedBlockingCount: options?.withDecisions ? blockingCount : 0,
      outdatedBlockingCount: 0,
      warningCount: 0,
      reviewedWarningCount: 0,
      isCurrentRevisionConfirmed: false,
      blockers: [],
    },
    confirmations: [],
  };
}

function ReviewHarness({
  detail,
  onState,
}: {
  detail: ExamBlueprintDraftDetailResponse;
  onState?: (state: ReturnType<typeof useReview>) => void;
}) {
  const state = useReview(detail, detail.draft.workingDraft.title);
  onState?.(state);
  return (
    <div>
      <Structure state={state} />
      <Findings state={state} />
    </div>
  );
}

function renderReview(
  detail: ExamBlueprintDraftDetailResponse,
  onState?: (state: ReturnType<typeof useReview>) => void,
) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: "/exams/new", key: uid() }]}>
      <ReviewHarness detail={detail} onState={onState} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

describe("Exam structure review editor", () => {
  it("renders scoped add buttons inside their containers with distinct visual weight", () => {
    const sourceId = uid();
    const q1Id = uid();
    const q1bId = uid();
    const detail = makeDetail(
      {
        id: uid(),
        title: "Synthetic Algorithms Midterm",
        structuralSourceReferences: [{ documentId: sourceId }],
        sections: [
          {
            id: uid(),
            title: "Section A",
            answeringPolicy: { mode: "all" },
            items: [
              {
                id: q1Id,
                kind: "group",
                children: [
                  { id: uid(), kind: "question", marksHundredths: 500 },
                  {
                    id: q1bId,
                    kind: "group",
                    children: [{ id: uid(), kind: "question", marksHundredths: 500 }],
                  },
                ],
              },
            ],
          },
          {
            id: uid(),
            title: "Section B",
            answeringPolicy: { mode: "all" },
            items: [{ id: uid(), kind: "question", marksHundredths: 1000 }],
          },
        ],
        extractionIssues: [],
      },
      {
        mutateDraft: (draft) => {
          draft.sections[1]!.title = "";
        },
      },
    );

    renderReview(detail);

    const sectionA = screen.getByRole("region", { name: "Section A" });
    const section2 = screen.getByRole("region", { name: "Section 2" });

    const addPartQ1 = within(sectionA).getByRole("button", { name: "Add part to Q1" });
    const addPartQ1b = within(sectionA).getByRole("button", { name: "Add part to Q1(b)" });
    const addQuestionA = within(sectionA).getByRole("button", {
      name: "Add question to Section A",
    });
    const addQuestion2 = within(section2).getByRole("button", {
      name: "Add question to Section 2",
    });
    const addSection = screen.getByRole("button", { name: "Add section" });

    expect(addPartQ1.className).toContain("ed-ghost");
    expect(addPartQ1b.className).toContain("ed-ghost");
    expect(addQuestionA.className).toContain("ed-secondary");
    expect(addQuestion2.className).toContain("ed-secondary");
    expect(addSection.className).toContain("ed-secondary");
    expect(sectionA.contains(addSection)).toBe(false);
    expect(section2.contains(addSection)).toBe(false);

    fireEvent.click(addPartQ1b);
    expect(within(sectionA).getByLabelText("Section A · Q1(b)(ii) marks")).toBeVisible();

    fireEvent.click(addPartQ1);
    expect(within(sectionA).getByLabelText("Section A · Q1(c) marks")).toBeVisible();

    fireEvent.click(addQuestionA);
    expect(within(sectionA).getByLabelText("Section A · Q2 marks")).toBeVisible();

    fireEvent.click(addSection);
    expect(screen.getByRole("region", { name: "Section C" })).toBeVisible();
  });

  it("collapses and expands sections and groups while keeping mark totals visible", () => {
    const sourceId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Chemistry Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              children: [
                { id: uid(), kind: "question", marksHundredths: 600 },
                { id: uid(), kind: "question", marksHundredths: 400 },
              ],
            },
            { id: uid(), kind: "question", marksHundredths: 500 },
          ],
        },
        {
          id: uid(),
          title: "Section B",
          answeringPolicy: { mode: "all" },
          items: [{ id: uid(), kind: "question" }],
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    const sectionA = screen.getByRole("region", { name: "Section A" });
    const sectionAToggle = within(sectionA).getByRole("button", {
      name: /^Section A(?!.* actions$)/,
    });
    expect(sectionAToggle).toHaveAttribute("aria-expanded", "true");
    expect(sectionAToggle).toHaveTextContent("15 marks");

    const q1Toggle = within(sectionA).getByRole("button", { name: /^Q1/ });
    expect(q1Toggle).toHaveAttribute("aria-expanded", "true");
    expect(q1Toggle).toHaveTextContent("10 marks");

    // Collapse Q1 group — child marks input hides while 10 marks stays visible in Q1 header
    fireEvent.click(q1Toggle);
    expect(q1Toggle).toHaveAttribute("aria-expanded", "false");
    expect(q1Toggle).toHaveTextContent("10 marks");
    expect(within(sectionA).queryByLabelText("Section A · Q1(a) marks")).toBeNull();

    // Collapse Section A — questions hide while 15 marks stays visible in Section A header
    fireEvent.click(sectionAToggle);
    expect(sectionAToggle).toHaveAttribute("aria-expanded", "false");
    expect(sectionAToggle).toHaveTextContent("15 marks");
    expect(within(sectionA).queryByRole("button", { name: /^Q1/ })).toBeNull();

    // Collapse all sections and verify Section B still shows missing marks status when collapsed
    fireEvent.click(screen.getByRole("button", { name: "Collapse sections" }));
    const sectionBToggle = within(screen.getByRole("region", { name: "Section B" })).getByRole(
      "button",
      { name: /^Section B(?!.* actions$)/ },
    );
    expect(sectionBToggle).toHaveAttribute("aria-expanded", "false");
    expect(sectionBToggle).toHaveTextContent("Marks incomplete (1 missing)");

    // Expand all restores nested fields
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(sectionAToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Section A · Q1(a) marks")).toBeVisible();
  });

  it("shows missing-mark and total-conflict prompts inline at the mark field and clears them on fix", () => {
    const sourceId = uid();
    const partId = uid();
    const groupId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Physics Exam",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: groupId,
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: 1000 }],
              children: [
                { id: uid(), kind: "question", marksHundredths: 400 },
                { id: partId, kind: "question" },
              ],
            },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "MISSING_MARKS",
          severity: "blocking",
          targetId: partId,
          message: "Mark missing on Q1(b).",
          resolution: "enter-mark",
        },
      ],
    });

    renderReview(detail);

    const markInput = screen.getByLabelText("Section A · Q1(b) marks");
    expect(markInput).toHaveAttribute("aria-invalid", "true");
    const describedBy = markInput.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(
      "Missing mark — enter the printed mark.",
    );

    // Invalid mark shows inline validation feedback
    fireEvent.change(markInput, { target: { value: "0" } });
    expect(markInput).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(markInput.getAttribute("aria-describedby")!)).toHaveTextContent(
      /Invalid mark/,
    );

    // Conflicting mark shows inline total conflict at the mark field
    fireEvent.change(markInput, { target: { value: "8" } });
    expect(markInput).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(markInput.getAttribute("aria-describedby")!)).toHaveTextContent(
      /Differs from printed total for Q1/,
    );

    // Matching mark resolves both the inline prompt and the top summary status
    fireEvent.change(markInput, { target: { value: "6" } });
    expect(markInput).not.toHaveAttribute("aria-invalid", "true");
    expect(markInput.getAttribute("aria-describedby")).toBeNull();
    expect(screen.getByText("1 of 1 required check complete")).toBeVisible();
  });

  it("expands collapsed ancestors and focuses the target field when clicking Next", () => {
    const sourceId = uid();
    const secAId = uid();
    const secBId = uid();
    const missingLeafId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic History Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: secAId,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [{ id: uid(), kind: "question", marksHundredths: 1000 }],
        },
        {
          id: secBId,
          title: "Section B",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              children: [{ id: missingLeafId, kind: "question" }],
            },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "INVALID_CHOICE_RULE",
          severity: "blocking",
          targetId: secAId,
          message: "Printed answering rule needs confirmation.",
        },
        {
          code: "MISSING_MARKS",
          severity: "blocking",
          targetId: missingLeafId,
          message: "Mark missing for Q2(a).",
          resolution: "enter-mark",
        },
      ],
    });

    renderReview(detail);

    // Collapse both Q2 group and Section B so the missing mark is hidden inside two collapsed ancestors
    const sectionB = screen.getByRole("region", { name: "Section B" });
    fireEvent.click(within(sectionB).getByRole("button", { name: /^Q2/ }));
    fireEvent.click(within(sectionB).getByRole("button", { name: /^Section B(?!.* actions$)/ }));
    expect(screen.queryByLabelText("Section B · Q2(a) marks")).toBeNull();

    // First click on Next expands Section B and Q2, then focuses Q2(a) marks input
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const markInput = screen.getByLabelText("Section B · Q2(a) marks");
    expect(markInput).toBeVisible();
    expect(markInput).toHaveFocus();

    // Second click on Next jumps to the remaining finding's confirmation checkbox
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(
      screen.getByRole("checkbox", {
        name: /I checked this against the past paper and confirm it is correct/,
      }),
    ).toHaveFocus();
  });

  it("hides empty guidance and instructions until toggled and shows pre-populated ones immediately", () => {
    const sourceId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Biology Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              children: [
                { id: uid(), kind: "question", marksHundredths: 500 },
                {
                  id: uid(),
                  kind: "question",
                  marksHundredths: 500,
                  guidance: "Include a labelled diagram.",
                },
              ],
            },
          ],
        },
        {
          id: uid(),
          title: "Section B",
          instructions: "Answer all questions in full sentences.",
          answeringPolicy: { mode: "all" },
          items: [{ id: uid(), kind: "question", marksHundredths: 1000 }],
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    // Pre-populated guidance and instructions are shown immediately
    expect(screen.getByLabelText("Section A · Q1(b) guidance")).toHaveValue(
      "Include a labelled diagram.",
    );
    expect(screen.queryByRole("button", { name: "Add guidance for Q1(b)" })).toBeNull();
    expect(screen.getByDisplayValue("Answer all questions in full sentences.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add instructions for Section B" })).toBeNull();

    // Empty guidance and instructions are hidden behind quiet toggle buttons
    expect(screen.queryByLabelText("Section A · Q1(a) guidance")).toBeNull();
    expect(screen.queryByLabelText("Section A · Q1 (group) guidance")).toBeNull();

    // Clicking "Add guidance for Q1(a)" reveals and focuses its input
    fireEvent.click(screen.getByRole("button", { name: "Add guidance for Q1(a)" }));
    const guidanceInput = screen.getByLabelText("Section A · Q1(a) guidance");
    expect(guidanceInput).toBeVisible();
    expect(guidanceInput).toHaveFocus();

    // Clicking "Add instructions for Section A" reveals and focuses its textarea
    const sectionA = screen.getByRole("region", { name: "Section A" });
    fireEvent.click(
      within(sectionA).getByRole("button", { name: "Add instructions for Section A" }),
    );
    const instructionsArea = within(sectionA).getByLabelText("Instructions");
    expect(instructionsArea).toBeVisible();
    expect(instructionsArea).toHaveFocus();
  });

  it("opens existing saved drafts unchanged and serializes valid save payloads", () => {
    const sourceId = uid();
    const leafId = uid();
    const detail = makeDetail(
      {
        id: uid(),
        title: "Synthetic Saved Draft",
        structuralSourceReferences: [{ documentId: sourceId }],
        sections: [
          {
            id: uid(),
            title: "Section A",
            instructions: "Show all steps.",
            answeringPolicy: { mode: "all" },
            items: [
              {
                id: leafId,
                kind: "question",
                marksHundredths: 1000,
                guidance: "Accept equivalent forms.",
              },
            ],
          },
        ],
        extractionIssues: [
          {
            code: "OTHER_EXTRACTION_ISSUE",
            severity: "blocking",
            targetId: leafId,
            message: "Double-check numbering.",
          },
        ],
      },
      { withDecisions: true },
    );

    let latestState: ReturnType<typeof useReview> | undefined;
    renderReview(detail, (state) => {
      latestState = state;
    });

    expect(latestState?.dirty).toBe(false);
    expect(SaveExamBlueprintDraftRequestSchema.safeParse(latestState?.input).success).toBe(true);
    expect(screen.getByLabelText("Section A · Q1 marks")).toHaveValue("10");
    expect(screen.getByLabelText("Section A · Q1 guidance")).toHaveValue(
      "Accept equivalent forms.",
    );
    expect(screen.getByDisplayValue("Show all steps.")).toBeVisible();
    expect(screen.getByText("1 of 1 required check complete")).toBeVisible();

    // Editing marks preserves untouched guidance, instructions, and decision serialization cleanly
    fireEvent.change(screen.getByLabelText("Section A · Q1 marks"), { target: { value: "12" } });
    expect(latestState?.dirty).toBe(true);
    const parsed = SaveExamBlueprintDraftRequestSchema.safeParse(latestState?.input);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.workingDraft.sections[0]?.instructions).toBe("Show all steps.");
    expect(parsed.data?.workingDraft.sections[0]?.items[0]).toMatchObject({
      id: leafId,
      rawMarks: "12",
      guidance: "Accept equivalent forms.",
    });
  });

  it("supports two-way navigation between Findings and collapsed mark fields", () => {
    const sourceId = uid();
    const missingLeafId = uid();
    const reviewedLeafId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Navigation Exam",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            { id: missingLeafId, kind: "question" },
            { id: reviewedLeafId, kind: "question", marksHundredths: 500 },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "MISSING_MARKS",
          severity: "blocking",
          targetId: missingLeafId,
          message: "Missing mark on Q1.",
          resolution: "enter-mark",
        },
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "blocking",
          targetId: reviewedLeafId,
          message: "Verify sub-label on Q2.",
        },
      ],
    });

    renderReview(detail);

    // Jump from Q2 inline indicator directly to its finding confirmation checkbox
    fireEvent.click(screen.getByRole("button", { name: "Go to finding" }));
    expect(
      screen.getByRole("checkbox", {
        name: /I checked this against the past paper and confirm it is correct/,
      }),
    ).toHaveFocus();

    // Collapse Section A, then click "Go to mark" in Findings to expand and focus Q1 marks
    const sectionA = screen.getByRole("region", { name: "Section A" });
    const toggle = within(sectionA).getByRole("button", { name: /^Section A(?!.* actions$)/ });
    const controlsId = toggle.getAttribute("aria-controls");
    expect(controlsId && document.getElementById(controlsId)).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle.getAttribute("aria-controls")).toBeNull();
    expect(screen.queryByLabelText("Section A · Q1 marks")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Go to mark" }));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Section A · Q1 marks")).toHaveFocus();
  });

  it("wraps long mark badges without shrink-0 and keeps header rows flex-wrapped beside Tools", () => {
    const sourceId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Mobile Layout Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              children: [
                { id: uid(), kind: "question", marksHundredths: 500 },
                {
                  id: uid(),
                  kind: "group",
                  children: [
                    { id: uid(), kind: "question" },
                    { id: uid(), kind: "question" },
                  ],
                },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    const sectionA = screen.getByRole("region", { name: "Section A" });
    const sectionToggle = within(sectionA).getByRole("button", {
      name: /^Section A(?!.* actions$)/,
    });
    const q1bToggle = within(sectionA).getByRole("button", { name: /^Q1\(b\)/ });

    const q1bBadgeLabel = within(q1bToggle).getByText("Marks incomplete (2 missing)");
    const q1bBadge = q1bBadgeLabel.parentElement!;
    expect(q1bBadge.className).not.toContain("shrink-0");
    expect(q1bBadge.className).toContain("max-w-full");
    expect(q1bBadge.className).toContain("whitespace-normal");

    const q1bHeaderRow = q1bToggle.parentElement!;
    expect(q1bHeaderRow.className).toContain("flex-wrap");
    expect(q1bHeaderRow.className).toContain("justify-between");
    const actions = within(q1bHeaderRow).getByRole("button", {
      name: "Section A · Q1(b) (subgroup) actions",
    });
    expect(q1bToggle.contains(actions)).toBe(false);

    const sectionHeaderRow = sectionToggle.parentElement!;
    expect(sectionHeaderRow.className).toContain("flex-wrap");
    expect(sectionHeaderRow.className).toContain("justify-between");
    const sectionBadge = within(sectionToggle).getByText("5 marks · 2 missing").parentElement!;
    expect(sectionBadge.className).not.toContain("shrink-0");
    expect(sectionBadge.className).toContain("max-w-full");
    expect(sectionBadge.className).toContain("whitespace-normal");
  });

  function nestedPaper() {
    const leaf = (marksHundredths: number, level: object = {}) => ({
      id: uid(),
      kind: "question",
      marksHundredths,
      ...level,
    });
    return makeDetail({
      id: uid(),
      title: "SYN202 Synthetic Nested Paper",
      structuralSourceReferences: [{ documentId: uid() }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            leaf(100, { cognitiveLevel: "analyze", difficulty: "easy" }),
            {
              id: uid(),
              kind: "group",
              children: [leaf(50), { id: uid(), kind: "group", children: [leaf(100), leaf(1250)] }],
            },
          ],
        },
      ],
      extractionIssues: [],
    });
  }

  it("ends every nested mark field at the same right edge with right-aligned figures", () => {
    renderReview(nestedPaper());
    const marks = ["Q1", "Q2(a)", "Q2(b)(i)", "Q2(b)(ii)"].map((name) =>
      screen.getByLabelText(`Section A · ${name} marks`),
    );
    const columns = marks.map((mark) => {
      expect(mark).toHaveClass("text-right", "tabular-nums");
      const row = mark.closest("[data-mark-row]")!;
      expect(row.lastElementChild).toContainElement(mark);
      return row.className;
    });
    expect(new Set(columns).size).toBe(1);
    // Anything between a nested field and its question card may only add space on the left.
    const card = marks[1]!.closest(".rounded-ed-control.border")!;
    for (const mark of marks.slice(1))
      for (
        let box = mark.closest("[data-mark-row]")!.parentElement!;
        box !== card;
        box = box.parentElement!
      )
        expect(box.className).not.toMatch(
          /(^|[\s:])(p|px|pr|m|mx|mr|border|border-r|border-x)(-\d|\s|$)/,
        );
  });

  it("moves and removes nested parts from one labelled menu per row", () => {
    let state: ReturnType<typeof useReview> | undefined;
    renderReview(nestedPaper(), (next) => (state = next));
    const parts = () => {
      const group = state!.draft.sections[0]!.items[1]!;
      if (group.kind !== "group") throw new Error("Expected a group");
      return group.children.map((child) => child.kind);
    };
    expect(screen.queryByRole("button", { name: /^(Move|Remove) / })).toBeNull();
    const openMenu = (name: string) => {
      const trigger = screen.getByRole("button", { name: name + " actions" });
      trigger.focus();
      fireEvent.click(trigger);
      return within(screen.getByRole("menu"));
    };
    expect(parts()).toEqual(["question", "group"]);
    let menu = openMenu("Section A · Q2(a)");
    expect(menu.getByRole("menuitem", { name: "Move up" })).toBeDisabled();
    fireEvent.click(menu.getByRole("menuitem", { name: "Move down" }));
    expect(parts()).toEqual(["group", "question"]);
    menu = openMenu("Section A · Q2(b)");
    expect(menu.getByRole("menuitem", { name: "Move down" })).toBeDisabled();
    fireEvent.click(menu.getByRole("menuitem", { name: "Remove" }));
    expect(parts()).toEqual(["group"]);
  });

  it("uses the singular only for exactly one mark", () => {
    renderReview(nestedPaper());
    const mark = screen.getByLabelText("Section A · Q1 marks");
    const row = mark.closest(".rounded-ed-control.border")!;
    for (const [value, label] of [
      ["1", "1 mark"],
      ["2", "2 marks"],
      ["0.5", "0.5 marks"],
    ] as const) {
      fireEvent.change(mark, { target: { value } });
      expect(within(row as HTMLElement).getByText(label)).toBeVisible();
    }
    expect(document.body.textContent).not.toMatch(/(^|[^\d.])1 marks/);
  });

  it("hides the cognitive level and keeps it when the difficulty changes", () => {
    let state: ReturnType<typeof useReview> | undefined;
    renderReview(nestedPaper(), (next) => (state = next));
    expect(screen.queryByText("Cognitive level")).toBeNull();
    expect(screen.queryByLabelText(/cognitive level/i)).toBeNull();
    fireEvent.change(screen.getByLabelText("Section A · Q1 difficulty"), {
      target: { value: "hard" },
    });
    expect(state!.input.workingDraft.sections[0]!.items[0]).toMatchObject({
      cognitiveLevel: "analyze",
      difficulty: "hard",
    });
  });

  it("keeps pre-populated guidance and instructions mounted and focused when cleared", () => {
    const sourceId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Optional Fields Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          instructions: "Answer all parts carefully.",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              guidance: "Use standard notation.",
              children: [
                {
                  id: uid(),
                  kind: "question",
                  marksHundredths: 500,
                  guidance: "Show all intermediate steps.",
                },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    const sectionInstructions = screen.getByLabelText("Instructions");
    sectionInstructions.focus();
    fireEvent.focus(sectionInstructions);
    fireEvent.change(sectionInstructions, { target: { value: "" } });
    expect(sectionInstructions).toBeInTheDocument();
    expect(sectionInstructions).toHaveFocus();
    expect(sectionInstructions).toHaveValue("");
    fireEvent.change(sectionInstructions, { target: { value: "Use blue or black ink." } });
    expect(sectionInstructions).toHaveValue("Use blue or black ink.");
    expect(sectionInstructions).toHaveFocus();

    const groupGuidance = screen.getByLabelText("Section A · Q1 (group) guidance");
    groupGuidance.focus();
    fireEvent.focus(groupGuidance);
    fireEvent.change(groupGuidance, { target: { value: "" } });
    expect(groupGuidance).toBeInTheDocument();
    expect(groupGuidance).toHaveFocus();
    expect(groupGuidance).toHaveValue("");
    fireEvent.change(groupGuidance, { target: { value: "Explain every assumption." } });
    expect(groupGuidance).toHaveValue("Explain every assumption.");
    expect(groupGuidance).toHaveFocus();

    const questionGuidance = screen.getByLabelText("Section A · Q1(a) guidance");
    questionGuidance.focus();
    fireEvent.focus(questionGuidance);
    fireEvent.change(questionGuidance, { target: { value: "" } });
    expect(questionGuidance).toBeInTheDocument();
    expect(questionGuidance).toHaveFocus();
    expect(questionGuidance).toHaveValue("");
    fireEvent.change(questionGuidance, { target: { value: "Round to 2 decimal places." } });
    expect(questionGuidance).toHaveValue("Round to 2 decimal places.");
    expect(questionGuidance).toHaveFocus();
  });

  it("counts invalid marks as invalid rather than missing in summary and ancestor badges", () => {
    const sourceId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Invalid Marks Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              children: [
                { id: uid(), kind: "question", marksHundredths: 500 },
                { id: uid(), kind: "question", marksHundredths: 500 },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    const sectionA = screen.getByRole("region", { name: "Section A" });
    const sectionToggle = within(sectionA).getByRole("button", {
      name: /^Section A(?!.* actions$)/,
    });
    const q1Toggle = within(sectionA).getByRole("button", { name: /^Q1/ });

    fireEvent.change(screen.getByLabelText("Section A · Q1(b) marks"), {
      target: { value: "0" },
    });

    expect(screen.getByText("1 invalid mark")).toBeVisible();
    expect(screen.queryByText(/missing mark/i)).toBeNull();
    expect(q1Toggle).toHaveTextContent("5 marks · 1 invalid");
    expect(q1Toggle).not.toHaveTextContent(/missing/i);
    expect(sectionToggle).toHaveTextContent("5 marks · 1 invalid");
    expect(sectionToggle).not.toHaveTextContent(/missing/i);

    // Clearing the sibling leaf reports both invalid and missing counts accurately
    fireEvent.change(screen.getByLabelText("Section A · Q1(a) marks"), {
      target: { value: "" },
    });
    expect(screen.getByText("1 missing mark · 1 invalid mark")).toBeVisible();
    expect(q1Toggle).toHaveTextContent("1 invalid · 1 missing");
    expect(sectionToggle).toHaveTextContent("1 invalid · 1 missing");
  });

  it("advances Next past a resolved middle target to the following target and wraps cleanly", () => {
    const sourceId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Jump Cursor Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: uid(),
              kind: "group",
              children: [
                {
                  id: uid(),
                  kind: "group",
                  children: [
                    { id: uid(), kind: "question" },
                    { id: uid(), kind: "question" },
                  ],
                },
                { id: uid(), kind: "question" },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    const nextButton = () => screen.getByRole("button", { name: "Next" });
    expect(nextButton()).toHaveAttribute("title", "Jump to next unresolved item (Q1(a)(i))");

    fireEvent.click(nextButton());
    expect(screen.getByLabelText("Section A · Q1(a)(i) marks")).toHaveFocus();
    expect(nextButton()).toHaveAttribute("title", "Jump to next unresolved item (Q1(a)(ii))");

    fireEvent.click(nextButton());
    const secondInput = screen.getByLabelText("Section A · Q1(a)(ii) marks");
    expect(secondInput).toHaveFocus();
    expect(nextButton()).toHaveAttribute("title", "Jump to next unresolved item (Q1(b))");

    // Resolve the 2nd target; Next must advance to the 3rd target (Q1(b)), not wrap back to #1
    fireEvent.change(secondInput, { target: { value: "4" } });
    expect(nextButton()).toHaveAttribute("title", "Jump to next unresolved item (Q1(b))");

    fireEvent.click(nextButton());
    expect(screen.getByLabelText("Section A · Q1(b) marks")).toHaveFocus();
    expect(nextButton()).toHaveAttribute("title", "Jump to next unresolved item (Q1(a)(i))");

    // After the last target, Next wraps cleanly back to the 1st remaining target
    fireEvent.click(nextButton());
    expect(screen.getByLabelText("Section A · Q1(a)(i) marks")).toHaveFocus();
  });

  it("links finding resolution inputs to the finding heading and message via aria-describedby", () => {
    const sourceId = uid();
    const secAId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Finding Context Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: secAId,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [{ id: uid(), kind: "question", marksHundredths: 1000 }],
        },
      ],
      extractionIssues: [
        {
          code: "INVALID_CHOICE_RULE",
          severity: "blocking",
          targetId: secAId,
          message: "Printed answering rule needs confirmation.",
        },
      ],
    });

    renderReview(detail);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const resolutionInput = screen.getByRole("checkbox", {
      name: /I checked this against the past paper and confirm it is correct/,
    });
    expect(resolutionInput).toHaveFocus();

    const describedBy = resolutionInput.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const ids = describedBy!.split(/\s+/).filter(Boolean);
    expect(ids).toHaveLength(2);
    expect(document.getElementById(ids[0]!)).toHaveTextContent("Section A Needs review");
    expect(document.getElementById(ids[1]!)).toHaveTextContent(
      "Printed answering rule needs confirmation.",
    );
  });

  it("shows calculated single missing mark with arithmetic explanation, applies in one click, and clears tag on manual edit", () => {
    const sourceId = uid();
    const groupId = uid();
    const partBId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Calculated Mark Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: groupId,
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: 2000 }],
              children: [
                { id: uid(), kind: "question", marksHundredths: 1500 },
                { id: partBId, kind: "question" },
              ],
            },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "MISSING_MARKS",
          severity: "blocking",
          targetId: partBId,
          message: "No mark printed for Q1(b).",
          resolution: "enter-mark",
        },
      ],
    });

    let latestState: ReturnType<typeof useReview> | undefined;
    renderReview(detail, (state) => {
      latestState = state;
    });

    // Does not auto-save or auto-fill the missing mark before lecturer clicks
    const markInput = screen.getByLabelText("Section A · Q1(b) marks");
    expect(markInput).toHaveValue("");
    expect(latestState?.dirty).toBe(false);
    expect(screen.getByText("Calculated: 5 marks (printed total 20 − 15 assigned)")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Apply calculated mark (5)" }));
    expect(markInput).toHaveValue("5");
    expect(screen.getByText("Calculated")).toBeVisible();
    expect(screen.getByText("1 of 1 required check complete")).toBeVisible();
    expect(SaveExamBlueprintDraftRequestSchema.safeParse(latestState?.input).success).toBe(true);
    // Original candidate remains untouched (never saved as a printed mark)
    const origGroup = detail.draft.originalCandidate.sections[0]!.items[0]!;
    if (origGroup.kind === "group") {
      expect("marksHundredths" in origGroup.children[1]!).toBe(false);
    }

    // Manual edit removes the Calculated badge
    fireEvent.change(markInput, { target: { value: "6" } });
    expect(screen.queryByText("Calculated")).toBeNull();
  });

  it("lets lecturer adjust a suggested split inline and apply all parts in one step while keeping blocking findings open", () => {
    const sourceId = uid();
    const groupId = uid();
    const partAId = uid();
    const partBId = uid();
    const partCId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Suggested Split Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: groupId,
              kind: "group",
              statedTotals: [{ basis: "required", marksHundredths: 1500 }],
              children: [
                { id: partAId, kind: "question" },
                { id: partBId, kind: "question" },
                { id: partCId, kind: "question" },
              ],
            },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "UNREADABLE_STRUCTURE",
          severity: "blocking",
          targetId: groupId,
          message: "Verify table layout for Q1.",
        },
      ],
    });

    let latestState: ReturnType<typeof useReview> | undefined;
    renderReview(detail, (state) => {
      latestState = state;
    });

    const splitPanel = screen.getByRole("group", { name: "Suggested mark split for Q1" });
    expect(within(splitPanel).getByText("Suggested (not printed)")).toBeVisible();
    expect(within(splitPanel).getByText("Split total: 15 of 15 marks")).toBeVisible();

    // Adjust parts inline before applying all at once (4 + 5 + 6 = 15)
    fireEvent.change(within(splitPanel).getByLabelText("Suggested mark for Q1(a)"), {
      target: { value: "4" },
    });
    fireEvent.change(within(splitPanel).getByLabelText("Suggested mark for Q1(c)"), {
      target: { value: "6" },
    });
    expect(within(splitPanel).getByText("Split total: 15 of 15 marks")).toBeVisible();

    fireEvent.click(within(splitPanel).getByRole("button", { name: "Apply all (3 parts)" }));

    expect(screen.getByLabelText("Section A · Q1(a) marks")).toHaveValue("4");
    expect(screen.getByLabelText("Section A · Q1(b) marks")).toHaveValue("5");
    expect(screen.getByLabelText("Section A · Q1(c) marks")).toHaveValue("6");
    expect(screen.getAllByText("Suggested (not printed)")).toHaveLength(3);
    expect(SaveExamBlueprintDraftRequestSchema.safeParse(latestState?.input).success).toBe(true);

    // Blocking structural finding still requires explicit review
    expect(screen.getByText("0 of 1 required check complete")).toBeVisible();
    expect(
      screen.getByRole("checkbox", {
        name: /I checked this against the past paper and confirm it is correct/,
      }),
    ).toBeVisible();
  });

  it("keeps edited preview, mismatch warning, and disabled Apply all when collapsing an edited split", () => {
    const sourceId = uid();
    const items = Array.from({ length: 15 }, () => ({ id: uid(), kind: "question" as const }));
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Collapsed Edit Warning Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "all" },
          statedTotals: [{ basis: "required", marksHundredths: 6000 }],
          items,
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    const splitPanel = screen.getByRole("group", { name: "Suggested mark split for Section A" });
    expect(within(splitPanel).getByText("4 marks each across 15 parts")).toBeVisible();
    fireEvent.click(within(splitPanel).getByRole("button", { name: "Adjust parts" }));
    expect(within(splitPanel).getByLabelText("Suggested mark for Q15")).toHaveValue("4");
    fireEvent.change(within(splitPanel).getByLabelText("Suggested mark for Q1"), {
      target: { value: "14" },
    });

    // Collapse edited panel: must show edited summary + mismatch warning and keep Apply all disabled
    fireEvent.click(within(splitPanel).getByRole("button", { name: "Hide parts" }));
    expect(within(splitPanel).queryByText("4 marks each across 15 parts")).toBeNull();
    expect(within(splitPanel).getByText(/Q1: 14 · Q2: 4/)).toBeVisible();
    expect(within(splitPanel).getByText("Split total: 70 marks (target 60 marks)")).toBeVisible();
    expect(within(splitPanel).getByRole("button", { name: "Apply all (15 parts)" })).toBeDisabled();

    fireEvent.click(within(splitPanel).getByRole("button", { name: "Adjust parts" }));
    fireEvent.change(within(splitPanel).getByLabelText("Suggested mark for Q1"), {
      target: { value: "4" },
    });
    fireEvent.click(within(splitPanel).getByRole("button", { name: "Apply all (15 parts)" }));
    expect(screen.getByLabelText("Section A · Q1 marks")).toHaveValue("4");
    expect(screen.getByLabelText("Section A · Q15 marks")).toHaveValue("4");
    expect(screen.queryByRole("group", { name: "Suggested mark split for Section A" })).toBeNull();
  });

  it("blocks unequal choose-N edits and handles aggregate safe-integer overflow without throwing", () => {
    const sourceId = uid();
    const detail = makeDetail({
      id: uid(),
      title: "Synthetic Choose-2-of-3 Validation Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      sections: [
        {
          id: uid(),
          title: "Section A",
          answeringPolicy: { mode: "choose", requiredCount: 2 },
          statedTotals: [{ basis: "required", marksHundredths: 2000 }],
          items: [
            { id: uid(), kind: "question" },
            { id: uid(), kind: "question" },
            { id: uid(), kind: "question" },
          ],
        },
      ],
      extractionIssues: [],
    });

    renderReview(detail);

    const splitPanel = screen.getByRole("group", { name: "Suggested mark split for Section A" });
    const applyBtn = within(splitPanel).getByRole("button", { name: "Apply all (3 parts)" });
    expect(applyBtn).toBeEnabled();

    // Edit to 9, 11, 10 (same sum 30, but unequal per-question totals!)
    fireEvent.change(within(splitPanel).getByLabelText("Suggested mark for Q1"), {
      target: { value: "9" },
    });
    fireEvent.change(within(splitPanel).getByLabelText("Suggested mark for Q2"), {
      target: { value: "11" },
    });
    expect(
      within(splitPanel).getByText(/Each optional question must total 10 marks/),
    ).toBeVisible();
    expect(applyBtn).toBeDisabled();

    // Entering MAX_SAFE_INTEGER hundredths beside positive marks must render safely without RangeError
    fireEvent.change(within(splitPanel).getByLabelText("Suggested mark for Q1"), {
      target: { value: "90071992547409.91" },
    });
    expect(
      within(splitPanel).getByText(/Split total exceeds the maximum supported value/i),
    ).toBeVisible();
    expect(applyBtn).toBeDisabled();
  });

  it("PF-08.2: uses checkboxes for ordinary findings, supports optional notes, translates technical wording, bulk-confirms only reviewed items, and invalidates on edit", () => {
    const sourceId = uid();
    const secAId = uid();
    const q1Id = uid();
    const q2Id = uid();
    const detail = makeDetail({
      id: uid(),
      title: "PF-08.2 Educator Review UX Paper",
      structuralSourceReferences: [{ documentId: sourceId }],
      statedTotals: [{ basis: "required", marksHundredths: 1500 }],
      sections: [
        {
          id: secAId,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            { id: q1Id, kind: "question", marksHundredths: 500 },
            { id: q2Id, kind: "question", marksHundredths: 500 },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "UNREADABLE_STRUCTURE",
          severity: "blocking",
          targetId: q1Id,
          message: "Excluded 2 table evidence entries. Review the original source.",
        },
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "blocking",
          targetId: q2Id,
          message: "Verify a proposed total inconsistent with the source observations.",
        },
        {
          code: "TOTAL_MISMATCH",
          severity: "blocking",
          targetId: undefined,
          message: "The printed total matches neither offered nor required marks.",
        },
      ],
    });

    let latestState: ReturnType<typeof useReview> | undefined;
    renderReview(detail, (state) => {
      latestState = state;
    });

    // Educator-friendly descriptions replace technical phrasing
    expect(
      screen.getByText(/2 parts of the past paper could not be read automatically/i),
    ).toBeVisible();
    expect(screen.queryByText(/evidence entries/i)).toBeNull();
    expect(
      screen.getByText(/total printed on the past paper does not match the marks in this plan/i),
    ).toBeVisible();

    // 2 ordinary findings use checkboxes; 1 unresolved TOTAL_MISMATCH requires an explanation
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(screen.getByLabelText(/Explain why you are keeping this difference/)).toBeVisible();

    // Bulk confirm button starts disabled until items are actually inspected
    const bulkBtn = screen.getByRole("button", { name: /Confirm.*reviewed item/i });
    expect(bulkBtn).toBeDisabled();

    // Inspect only the first ordinary finding (via Next jump) -> bulk confirms ONLY that 1 item
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("button", { name: "Confirm 1 reviewed item" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm 1 reviewed item" }));

    expect(screen.getAllByRole("checkbox")[0]).toBeChecked();
    expect(screen.getAllByRole("checkbox")[1]).not.toBeChecked();
    expect(screen.getByText("1 of 3 required checks complete")).toBeVisible();
    expect(latestState?.hasIncompleteExplanations).toBe(false);

    // Optional note remains available on the confirmed checkbox item
    fireEvent.click(screen.getAllByRole("button", { name: "Add optional note" })[0]!);
    fireEvent.change(screen.getByLabelText("Review note (optional)"), {
      target: { value: "Matched against PDF page 2" },
    });
    expect(latestState?.input.reviewDecisions[0]).toMatchObject({
      status: "resolved",
      note: "Matched against PDF page 2",
    });

    // Editing Q1 marks invalidates Q1's confirmation checkbox AND resets its reviewed state
    fireEvent.change(screen.getByLabelText("Section A · Q1 marks"), { target: { value: "6" } });
    expect(screen.getAllByRole("checkbox")[0]).not.toBeChecked();
    expect(screen.getByText("0 of 3 required checks complete")).toBeVisible();
    expect(screen.getByRole("button", { name: /Confirm.*reviewed item/i })).toBeDisabled();
  });
});
