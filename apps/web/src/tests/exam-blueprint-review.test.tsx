import {
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  SourceDocumentSchema,
  type ExamBlueprintCandidate,
  type SourceDocument,
} from "@paperforge/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExamPage } from "../features/exam/ExamPage";

const DOC_COMPULSORY = "20000000-0000-4000-8000-000000000001";
const DOC_CHOOSE_N = "20000000-0000-4000-8000-000000000002";
const DOC_NESTED = "20000000-0000-4000-8000-000000000003";
const DOC_FRACTIONAL = "20000000-0000-4000-8000-000000000004";
const DOC_ISSUES = "20000000-0000-4000-8000-000000000005";
const DOC_UNUSABLE = "20000000-0000-4000-8000-000000000006";

const SEG_1 = "21000000-0000-4000-8000-000000000001";
const SEG_2 = "21000000-0000-4000-8000-000000000002";
const SEG_3 = "21000000-0000-4000-8000-000000000003";

const CAND_ID = "22000000-0000-4000-8000-000000000001";
const SEC_A = "22000000-0000-4000-8000-000000000010";
const SEC_B = "22000000-0000-4000-8000-000000000011";
const SEC_C = "22000000-0000-4000-8000-000000000012";
const N1 = "22000000-0000-4000-8000-000000000101";
const N2 = "22000000-0000-4000-8000-000000000102";
const N3 = "22000000-0000-4000-8000-000000000103";
const N4 = "22000000-0000-4000-8000-000000000104";
const N4A = "22000000-0000-4000-8000-000000000105";
const N4B = "22000000-0000-4000-8000-000000000106";
const N5 = "22000000-0000-4000-8000-000000000107";
const N5A = "22000000-0000-4000-8000-000000000108";
const N5AI = "22000000-0000-4000-8000-000000000109";
const N5AII = "22000000-0000-4000-8000-000000000110";
const N5B = "22000000-0000-4000-8000-000000000111";

function makeSource(
  id: string,
  fileName: string,
  overrides: Partial<SourceDocument> = {},
): SourceDocument {
  return SourceDocumentSchema.parse({
    id,
    fileName,
    format: "pdf",
    status: "ready",
    segments: [
      {
        id: SEG_1,
        text: "Section A\nAnswer all questions.\nQ1 Explain [10 marks]",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      { id: SEG_2, text: "Q2 Evaluate [-5 marks]", locator: { kind: "pdf-page", pageNumber: 2 } },
      {
        id: SEG_3,
        text: "Section C\nQ5(a) Compare [3] OR (b) Explain [3]",
        locator: { kind: "pdf-page", pageNumber: 3 },
      },
    ],
    warnings: [],
    ...overrides,
  });
}

function toSummary(source: SourceDocument) {
  return {
    id: source.id,
    fileName: source.fileName,
    format: source.format,
    status: source.status,
    segmentCount: source.segments.length,
    warningCount: source.warnings.length,
    retainedVisualCount: source.ingestion?.visualAssets.length ?? 0,
    unresolvedVisualCount: source.ingestion?.unresolvedVisuals.length ?? 0,
  };
}

function renderExamPage() {
  return render(
    <MemoryRouter initialEntries={["/exam"]}>
      <ExamPage />
    </MemoryRouter>,
  );
}

function mockBackend(config: {
  sources: SourceDocument[];
  onExtract?: (documentId: string, init: RequestInit | undefined) => Promise<Response> | Response;
  failSourceIds?: ReadonlySet<string>;
}) {
  const byId = new Map(config.sources.map((s) => [s.id.toLowerCase(), s]));
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "/api/v1/sources") {
      return Response.json({ sources: config.sources.map(toSummary) });
    }
    if (url.startsWith("/api/v1/sources/")) {
      const id = url.slice("/api/v1/sources/".length).toLowerCase();
      if (config.failSourceIds?.has(id)) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "The saved source was not found." } },
          { status: 404 },
        );
      }
      const source = byId.get(id);
      if (!source) {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "The saved source was not found." } },
          { status: 404 },
        );
      }
      return Response.json({ source });
    }
    if (url === "/api/v1/exams/blueprint-candidates/extract") {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { documentId?: string };
      if (config.onExtract) {
        return config.onExtract(parsed.documentId ?? "", init);
      }
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ExamPage — PF-06.3 blueprint review workspace", () => {
  it("selects a compulsory source, sends an offline-only request, extracts, and previews unconfirmed status", async () => {
    const compulsorySource = makeSource(DOC_COMPULSORY, "compulsory-2025.pdf");
    const candidate: ExamBlueprintCandidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Applied Systems Final",
      structuralSourceReferences: [{ documentId: DOC_COMPULSORY }],
      statedTotals: [{ marksHundredths: 2000, basis: "required" }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          instructions: "Answer all questions.",
          answeringPolicy: { mode: "all" },
          items: [
            { id: N1, kind: "question", marksHundredths: 1000 },
            { id: N2, kind: "question", marksHundredths: 1000 },
          ],
        },
      ],
      extractionIssues: [],
    });

    const extractSpy = vi.fn((_docId: string, init: RequestInit | undefined) => {
      const headers = new Headers(init?.headers);
      expect(headers.get(EXAM_INTENT_HEADER)).toBe(EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE);
      expect(JSON.parse(String(init?.body))).toEqual({
        documentId: DOC_COMPULSORY,
        mode: "offline",
      });
      return Response.json({ mode: "offline", candidate });
    });

    mockBackend({ sources: [compulsorySource], onExtract: extractSpy });
    renderExamPage();

    fireEvent.click(await screen.findByRole("button", { name: "Select compulsory-2025.pdf" }));
    const extractBtn = await screen.findByRole("button", {
      name: /extract blueprint \(offline\)/i,
    });
    fireEvent.click(extractBtn);

    expect(await screen.findByRole("region", { name: "Blueprint marks summary" })).toBeVisible();
    expect(extractSpy).toHaveBeenCalledTimes(1);

    const summary = screen.getByRole("region", { name: "Blueprint marks summary" });
    expect(within(summary).getAllByText("20").length).toBeGreaterThanOrEqual(2);
    expect(within(summary).getByText(/matches examblueprint schema/i)).toBeVisible();
    expect(screen.getByText(/unconfirmed and not saved/i)).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const preview = screen.getByRole("region", { name: "Blueprint structure preview" });
    expect(within(preview).getByText("Applied Systems Final")).toBeVisible();
    expect(within(preview).getByText("Q1")).toBeVisible();
    expect(within(preview).getByText("Q2")).toBeVisible();
    expect(within(preview).getAllByText("Offered: 20 marks").length).toBeGreaterThanOrEqual(2);
    expect(within(preview).getAllByText("Required: 20 marks").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/unconfirmed working-draft preview/i)).toBeVisible();
  });

  it("handles unusable sources, empty library link, extraction loading/cancellation, and retryable failures", async () => {
    const readySource = makeSource(DOC_COMPULSORY, "ready-exam.pdf");
    const unusableSource = makeSource(DOC_UNUSABLE, "blank-scan.pdf", {
      status: "unusable",
      segments: [],
      warnings: [{ code: "NO_USABLE_TEXT", message: "No text found." }],
    });

    // Empty library
    mockBackend({ sources: [] });
    const { unmount } = renderExamPage();
    expect(await screen.findByText("No saved sources yet.")).toBeVisible();
    expect(screen.getByRole("link", { name: /go to source library/i })).toHaveAttribute(
      "href",
      "/ingestion",
    );
    unmount();

    // Unusable source disables extraction; loading supports cancel; failure supports retry
    let attempt = 0;
    let abortedSignal: AbortSignal | undefined;
    mockBackend({
      sources: [readySource, unusableSource],
      onExtract: (_docId, init) => {
        attempt += 1;
        if (attempt === 1) {
          abortedSignal = init?.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return Response.json(
          {
            error: {
              code: "HTTP_ERROR",
              message: "No supported native evidence in this examination source.",
            },
          },
          { status: 422 },
        );
      },
    });

    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select blank-scan.pdf" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/marked unusable/i);
    expect(screen.getByRole("button", { name: /extract blueprint \(offline\)/i })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Select ready-exam.pdf" }));
    const extractBtn = await screen.findByRole("button", {
      name: /extract blueprint \(offline\)/i,
    });
    await waitFor(() => expect(extractBtn).toBeEnabled());
    fireEvent.click(extractBtn);

    expect(
      await screen.findByText(/extracting blueprint candidate offline from ready-exam\.pdf/i),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /cancel extraction/i }));
    expect(abortedSignal?.aborted).toBe(true);
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("Blueprint extraction was cancelled.");
    });

    fireEvent.click(screen.getByRole("button", { name: /extract blueprint \(offline\)/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No supported native evidence in this examination source.");
    expect(within(alert).getByRole("button", { name: /retry extraction/i })).toBeVisible();
  });

  it("renders choose-N 65/50 totals and nested 3-level hierarchies while preventing depth 4", async () => {
    const source = makeSource(DOC_CHOOSE_N, "choose-n-nested.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Networks Exam",
      structuralSourceReferences: [{ documentId: DOC_CHOOSE_N }],
      statedTotals: [
        { marksHundredths: 6500, basis: "offered" },
        { marksHundredths: 5000, basis: "required" },
      ],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            { id: N1, kind: "question", marksHundredths: 1000 },
            { id: N2, kind: "question", marksHundredths: 1000 },
          ],
        },
        {
          id: SEC_B,
          title: "Section B",
          instructions: "Answer any two of the three questions.",
          answeringPolicy: { mode: "choose", requiredCount: 2 },
          items: [
            { id: N3, kind: "question", marksHundredths: 1500 },
            {
              id: N4,
              kind: "group",
              children: [
                { id: N4A, kind: "question", marksHundredths: 600 },
                { id: N4B, kind: "question", marksHundredths: 900 },
              ],
            },
            {
              id: N5,
              kind: "group",
              children: [
                {
                  id: N5A,
                  kind: "group",
                  children: [
                    { id: N5AI, kind: "question", marksHundredths: 400 },
                    { id: N5AII, kind: "question", marksHundredths: 600 },
                  ],
                },
                { id: N5B, kind: "question", marksHundredths: 500 },
              ],
            },
          ],
        },
      ],
      extractionIssues: [],
    });

    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();

    fireEvent.click(await screen.findByRole("button", { name: "Select choose-n-nested.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));

    const totalsTable = await screen.findByRole("region", { name: "Section mark totals" });
    expect(totalsTable).toHaveTextContent("Choose 2 of 3");
    expect(totalsTable).toHaveTextContent("45");
    expect(totalsTable).toHaveTextContent("30");
    expect(totalsTable).toHaveTextContent("65");
    expect(totalsTable).toHaveTextContent("50");

    // 3-level nested labels and depth-4 prevention
    expect(screen.getByText("Q5(a)(i)")).toBeVisible();
    expect(screen.getByText("Q5(a)(ii)")).toBeVisible();
    expect(screen.queryByRole("button", { name: /split q5\(a\)\(i\)/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /split q5\(b\)/i })).toBeInTheDocument();
    expect(screen.getByText("Maximum nesting depth (3 levels)")).toBeVisible();
  });

  it("handles fractional marks accurately and rejects invalid mark entries without floating-point drift", async () => {
    const source = makeSource(DOC_FRACTIONAL, "fractional.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Fractional Paper",
      structuralSourceReferences: [{ documentId: DOC_FRACTIONAL }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          items: [
            { id: N1, kind: "question", marksHundredths: 150 },
            { id: N2, kind: "question", marksHundredths: 225 },
            { id: N3, kind: "question", marksHundredths: 375 },
            { id: N4, kind: "question", marksHundredths: 250 },
          ],
        },
      ],
      extractionIssues: [],
    });

    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();

    fireEvent.click(await screen.findByRole("button", { name: "Select fractional.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));

    const totals = await screen.findByRole("region", { name: "Section mark totals" });
    expect(totals).toHaveTextContent("10");

    // Edit Q1 to 0.1 and Q2 to 0.2 -> 0.1 + 0.2 + 3.75 + 2.5 = 6.55 exact
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "0.1" } });
    fireEvent.change(screen.getByLabelText("Marks for Q2"), { target: { value: "0.2" } });
    expect(totals).toHaveTextContent("6.55");

    // Enter invalid marks (-5, 1.234) -> inline error + indeterminate
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "-5" } });
    expect(screen.getByText("Positive, max 2 decimals")).toBeVisible();
    expect(totals).toHaveTextContent("Indet.");

    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "1.234" } });
    expect(screen.getByText("Positive, max 2 decimals")).toBeVisible();

    // Restore valid 0.1 -> exact again
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "0.1" } });
    expect(totals).toHaveTextContent("6.55");
  });

  it("surfaces blocking findings, warnings, source excerpts, unsupported policies, and never silently dismisses findings", async () => {
    const source = makeSource(DOC_ISSUES, "issues-exam.pdf", {
      status: "partial",
      warnings: [
        {
          code: "UNREADABLE_CONTENT",
          message: "Missing page",
          locator: { kind: "pdf-page", pageNumber: 2 },
        },
      ],
    });
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      structuralSourceReferences: [{ documentId: DOC_ISSUES }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          items: [
            { id: N1, kind: "question" },
            { id: N2, kind: "question", marksHundredths: 500 },
          ],
        },
        {
          id: SEC_B,
          title: "Section B",
          answeringPolicy: { mode: "choose", requiredCount: 3 },
          items: [
            { id: N3, kind: "question", marksHundredths: 500 },
            { id: N4, kind: "question", marksHundredths: 1000 },
          ],
        },
        {
          id: SEC_C,
          title: "Section C",
          items: [
            {
              id: N5,
              kind: "group",
              children: [
                { id: N5A, kind: "question", marksHundredths: 300 },
                { id: N5B, kind: "question", marksHundredths: 300 },
              ],
            },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "MISSING_MARKS",
          severity: "blocking",
          message: "No reliable leaf mark was found.",
          targetId: N1,
          sourceReference: { documentId: DOC_ISSUES, segmentId: SEG_1 },
          evidenceText: "Q1 Explain",
        },
        {
          code: "INVALID_CHOICE_RULE",
          severity: "blocking",
          message: "Invalid number of required alternatives.",
          targetId: SEC_B,
        },
        {
          code: "UNEQUAL_OPTIONAL_MARKS",
          severity: "blocking",
          message: "Optional questions have unequal marks.",
          targetId: SEC_B,
        },
        {
          code: "UNSUPPORTED_OPTIONAL_PATTERN",
          severity: "blocking",
          message: "Review an unsupported optional answering arrangement.",
          targetId: SEC_C,
          sourceReference: { documentId: DOC_ISSUES, segmentId: SEG_3 },
          evidenceText: "OR (b) Explain [3]",
        },
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Legacy text has no detailed extraction provenance.",
          sourceReference: { documentId: DOC_ISSUES },
        },
      ],
    });

    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();

    fireEvent.click(await screen.findByRole("button", { name: "Select issues-exam.pdf" }));
    expect(await screen.findByText(/partial extraction — review warnings/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /extract blueprint \(offline\)/i }));

    const findings = await screen.findByRole("region", { name: "Extraction review findings" });
    expect(within(findings).getByRole("button", { name: "Blocking (4)" })).toBeVisible();
    expect(within(findings).getByRole("button", { name: "Warnings (1)" })).toBeVisible();
    expect(within(findings).getByText("Q1 Explain")).toBeVisible();
    expect(within(findings).getByText("OR (b) Explain [3]")).toBeVisible();
    expect(within(findings).getByText(/Page 3 · Segment 3/)).toBeVisible();

    // Source ingestion warnings shown alongside extraction findings
    const srcWarnings = screen.getByRole("region", { name: "Source document warnings" });
    expect(within(srcWarnings).getByText(/Missing page/)).toBeVisible();

    // Filter to warnings only
    fireEvent.click(within(findings).getByRole("button", { name: "Warnings (1)" }));
    expect(
      within(findings).getByText(/legacy text has no detailed extraction provenance/i),
    ).toBeVisible();
    expect(
      within(findings).queryByText("No reliable leaf mark was found."),
    ).not.toBeInTheDocument();
    fireEvent.click(within(findings).getByRole("button", { name: "All (5)" }));

    // Edit Q1's missing mark to 5: draft updates, blocking extraction finding MUST remain recorded!
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "5" } });
    expect(within(findings).getByRole("button", { name: "Blocking (4)" })).toBeVisible();
    expect(within(findings).getByText("Draft edited · finding open")).toBeVisible();

    // Remove Q1 completely: finding MUST remain visible as "Removed from draft"
    fireEvent.click(screen.getByRole("button", { name: "Remove Q1" }));
    expect(within(findings).getByRole("button", { name: "Blocking (4)" })).toBeVisible();
    expect(within(findings).getByText(/removed from draft \(was q1\)/i)).toBeVisible();

    // Jump to source segment from finding
    const sourceTabButtons = within(findings).getAllByRole("button", { name: /source tab/i });
    fireEvent.click(sourceTabButtons[1]!);
    const highlighted = await screen.findByRole("region", { name: "Referenced source segment" });
    expect(within(highlighted).getByText(/Page 3 · Segment 3/)).toBeVisible();
    expect(within(highlighted).getByText(/OR \(b\) Explain \[3\]/)).toBeVisible();
    fireEvent.click(within(highlighted).getByRole("button", { name: /back to review/i }));

    // Fix title, policies, and Section B choose-N & marks -> valid schema & exact required marks
    fireEvent.change(screen.getByLabelText(/examination title/i), {
      target: { value: "Resolved Exam" },
    });
    const secA = screen.getByRole("region", { name: "Section A" });
    fireEvent.change(within(secA).getByLabelText("Answering policy"), {
      target: { value: "all" },
    });
    const secB = screen.getByRole("region", { name: "Section B" });
    expect(within(secB).getByText(/top-level items have unequal marks/i)).toBeVisible();
    fireEvent.change(within(secB).getByLabelText("Required count for Section B"), {
      target: { value: "1" },
    });
    // Now Q1 was removed so Section B's two questions are Q2 (5) and Q3 (10); equalize Q2 to 10
    fireEvent.change(within(secB).getByLabelText("Marks for Q2"), { target: { value: "10" } });

    const secC = screen.getByRole("region", { name: "Section C" });
    fireEvent.change(within(secC).getByLabelText("Answering policy"), {
      target: { value: "all" },
    });

    const checks = screen.getByRole("region", { name: "Working-draft validation checks" });
    expect(within(checks).getByText("Valid structure")).toBeVisible();
    // Section A: 5/5, Section B: 20/10 (choose 1 of 2), Section C: 6/6 -> Paper 31 offered / 21 required
    const totals = screen.getByRole("region", { name: "Section mark totals" });
    expect(totals).toHaveTextContent("31");
    expect(totals).toHaveTextContent("21");
    // Blocking extraction findings are STILL 4 (never silently dismissed!)
    const activeFindings = screen.getByRole("region", { name: "Extraction review findings" });
    expect(within(activeFindings).getByRole("button", { name: "Blocking (4)" })).toBeVisible();

    // Reset draft requires inline confirmation and restores original candidate
    fireEvent.click(screen.getByRole("button", { name: /reset draft/i }));
    const dialog = screen.getByRole("alertdialog", {
      name: /confirm discarding unsaved draft edits/i,
    });
    fireEvent.click(within(dialog).getByRole("button", { name: /discard edits & reset/i }));
    expect(screen.getByLabelText("Marks for Q1")).toHaveValue("");
  });

  it("supports adding, reordering, splitting, and confirming source switches on dirty drafts", async () => {
    const first = makeSource(DOC_COMPULSORY, "first-paper.pdf");
    const second = makeSource(DOC_NESTED, "second-paper.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Draft Paper",
      structuralSourceReferences: [{ documentId: DOC_COMPULSORY }],
      sections: [
        {
          id: SEC_A,
          title: "Alpha",
          answeringPolicy: { mode: "all" },
          items: [
            { id: N1, kind: "question", marksHundredths: 400 },
            { id: N2, kind: "question", marksHundredths: 600 },
          ],
        },
        {
          id: SEC_B,
          title: "Beta",
          answeringPolicy: { mode: "all" },
          items: [{ id: N3, kind: "question", marksHundredths: 1000 }],
        },
      ],
      extractionIssues: [
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Check Q1.",
          targetId: N1,
        },
      ],
    });

    const onExtract = vi.fn((docId: string) =>
      Response.json({
        mode: "offline",
        candidate: { ...candidate, structuralSourceReferences: [{ documentId: docId }] },
      }),
    );
    mockBackend({ sources: [first, second], onExtract });
    renderExamPage();

    fireEvent.click(await screen.findByRole("button", { name: "Select first-paper.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    await screen.findByRole("region", { name: "Alpha" });

    // Reorder Q1 down -> Q2 (6) moves before Q1 (4), derived numbering swaps cleanly
    fireEvent.click(screen.getByRole("button", { name: "Move Q1 down" }));
    expect(screen.getByLabelText("Marks for Q1")).toHaveValue("6");
    expect(screen.getByLabelText("Marks for Q2")).toHaveValue("4");

    // Reorder section Beta up
    fireEvent.click(screen.getByRole("button", { name: "Move Beta up" }));
    expect(screen.getByLabelText("Marks for Q1")).toHaveValue("10");

    // Split Q1 into subparts -> Q1(a) preserves 10, Q1(b) is empty
    fireEvent.click(screen.getByRole("button", { name: "Split Q1 into subquestions" }));
    expect(screen.getByLabelText("Marks for Q1(a)")).toHaveValue("10");
    expect(screen.getByLabelText("Marks for Q1(b)")).toHaveValue("");

    // Add a new section
    fireEvent.click(screen.getByRole("button", { name: /add section/i }));
    expect(screen.getByRole("region", { name: "Section C" })).toBeVisible();

    // Switching source with dirty draft prompts inline confirmation before calling extract again
    fireEvent.click(screen.getByRole("button", { name: /change source/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Select second-paper.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    expect(onExtract).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole("alertdialog", {
      name: /confirm discarding unsaved draft edits/i,
    });
    fireEvent.click(within(dialog).getByRole("button", { name: /keep editing/i }));
    expect(onExtract).toHaveBeenCalledTimes(1);
  });

  it("flags live stated-total drift after edits and filters findings by entity chip", async () => {
    const source = makeSource(DOC_COMPULSORY, "stated-totals.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Systems Paper",
      structuralSourceReferences: [{ documentId: DOC_COMPULSORY }],
      statedTotals: [{ marksHundredths: 2000, basis: "required" }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          answeringPolicy: { mode: "all" },
          statedTotals: [{ marksHundredths: 2000, basis: "unknown" }],
          items: [
            { id: N1, kind: "question", marksHundredths: 1000 },
            { id: N2, kind: "question", marksHundredths: 1000 },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Check Q1 phrasing.",
          targetId: N1,
        },
        {
          code: "OTHER_EXTRACTION_ISSUE",
          severity: "warning",
          message: "Check Q2 phrasing.",
          targetId: N2,
        },
      ],
    });

    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();

    fireEvent.click(await screen.findByRole("button", { name: "Select stated-totals.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));

    await screen.findByRole("region", { name: "Section A" });

    // Edit Q1 from 10 to 12 -> 22 differs from both paper required (20) and section unknown (20)
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "12" } });
    const checks = screen.getByRole("region", { name: "Working-draft validation checks" });
    expect(within(checks).getByText(/2 printed stated totals differ/i)).toBeVisible();

    // Click finding chip on Q1 to filter findings panel to Q1 only
    fireEvent.click(screen.getByRole("button", { name: /view 1 extraction finding for q1/i }));
    const findings = screen.getByRole("region", { name: "Extraction review findings" });
    expect(within(findings).getByText("Check Q1 phrasing.")).toBeVisible();
    expect(within(findings).queryByText("Check Q2 phrasing.")).not.toBeInTheDocument();
    fireEvent.click(within(findings).getByRole("button", { name: "Clear filter" }));
    expect(within(findings).getByText("Check Q2 phrasing.")).toBeVisible();
  });
});
