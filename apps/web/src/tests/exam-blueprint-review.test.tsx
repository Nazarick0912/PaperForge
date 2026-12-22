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
    if (url === "/api/v1/health") return Response.json({ data: { status: "ok" } });
    if (url === "/api/v1/sources") {
      return Response.json({ sources: config.sources.map(toSummary) });
    }
    if (url === "/api/v1/exams/blueprint-drafts") {
      return Response.json({ drafts: [] });
    }
    if (url === "/api/v1/exams/blueprints") {
      return Response.json({ blueprints: [] });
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

function createDeferredResponse() {
  let resolve!: (response: Response) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<Response>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSimpleCandidate(documentId: string, title: string, q1MarksHundredths: number) {
  return ExamBlueprintCandidateSchema.parse({
    id: CAND_ID,
    title,
    structuralSourceReferences: [{ documentId }],
    sections: [
      {
        id: SEC_A,
        title: "Section A",
        instructions: "Answer all questions carefully.",
        answeringPolicy: { mode: "all" },
        items: [
          { id: N1, kind: "question", marksHundredths: q1MarksHundredths },
          { id: N2, kind: "question", marksHundredths: 500 },
        ],
      },
    ],
    extractionIssues: [],
  });
}

describe("ExamPage — PF-06.3-R1 regressions", () => {
  it("PF063-01: locks draft-mutating controls during pending extraction, keeps preview/cancel accessible, and preserves draft on cancel or failure", async () => {
    const sourceA = makeSource(DOC_COMPULSORY, "source-a.pdf");
    const candidate5 = makeSimpleCandidate(DOC_COMPULSORY, "Source A Exam", 500);
    const candidate7 = makeSimpleCandidate(DOC_COMPULSORY, "Source A Exam", 700);
    const pendingRequests: Array<{
      deferred: ReturnType<typeof createDeferredResponse>;
      signal?: AbortSignal;
    }> = [];

    let callCount = 0;
    mockBackend({
      sources: [sourceA],
      onExtract: (_docId, init) => {
        callCount += 1;
        if (callCount === 1) {
          return Response.json({ mode: "offline", candidate: candidate5 });
        }
        const deferred = createDeferredResponse();
        const signal = init?.signal ?? undefined;
        signal?.addEventListener("abort", () => {
          deferred.reject(new DOMException("Aborted", "AbortError"));
        });
        pendingRequests.push({ deferred, signal });
        return deferred.promise;
      },
    });

    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select source-a.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    await screen.findByLabelText("Marks for Q1");
    expect(screen.getByLabelText("Marks for Q1")).toHaveValue("5");

    // Start re-extraction while draft is clean
    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    expect(
      await screen.findByText(/extracting blueprint candidate offline from source-a\.pdf/i),
    ).toBeVisible();

    // Mutating controls must be disabled and editing lock explained
    expect(screen.getByLabelText("Marks for Q1")).toBeDisabled();
    expect(screen.getByLabelText(/examination title/i)).toBeDisabled();
    expect(screen.getByRole("button", { name: /add section/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /add question/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /remove q1/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /move q1 down/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /split q1 into subquestions/i })).toBeDisabled();
    expect(screen.getByText(/editing is temporarily locked/i)).toBeVisible();

    // Programmatic change while pending must not mutate the draft or get silently overwritten
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "8" } });
    expect(screen.getByLabelText("Marks for Q1")).toHaveValue("5");

    // Non-mutating Details toggle and Blueprint preview tab stay accessible
    const detailsButtons = screen.getAllByRole("button", { name: /^details$/i });
    expect(detailsButtons[0]).toBeEnabled();
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    expect(screen.getByRole("region", { name: "Blueprint structure preview" })).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));

    // Resolve re-extraction -> controls restored with refreshed candidate (7)
    pendingRequests[0]!.deferred.resolve(Response.json({ mode: "offline", candidate: candidate7 }));
    await waitFor(() => {
      expect(screen.getByLabelText("Marks for Q1")).toHaveValue("7");
      expect(screen.getByLabelText("Marks for Q1")).toBeEnabled();
    });

    // Edit draft to 9, confirm re-extract, then cancel -> draft stays 9 and controls restore
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    fireEvent.click(
      within(
        screen.getByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
      ).getByRole("button", { name: /discard edits & re-extract/i }),
    );
    await waitFor(() => expect(screen.getByLabelText("Marks for Q1")).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: /cancel extraction/i }));
    await waitFor(() => {
      expect(screen.getByLabelText("Marks for Q1")).toBeEnabled();
      expect(screen.getByLabelText("Marks for Q1")).toHaveValue("9");
    });

    // Confirm re-extract again, then fail -> draft still stays 9 and controls restore
    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    fireEvent.click(
      within(
        screen.getByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
      ).getByRole("button", { name: /discard edits & re-extract/i }),
    );
    await waitFor(() => expect(screen.getByLabelText("Marks for Q1")).toBeDisabled());
    pendingRequests[2]!.deferred.resolve(
      Response.json(
        { error: { code: "INTERNAL_ERROR", message: "Transient failure." } },
        { status: 500 },
      ),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Marks for Q1")).toBeEnabled();
      expect(screen.getByLabelText("Marks for Q1")).toHaveValue("9");
    });
  });

  it("PF063-02: binds Retry extraction to the failed source across picker changes, initial failure, repeated failures, dirty-draft edits, and cancellation", async () => {
    const sourceA = makeSource(DOC_COMPULSORY, "source-a.pdf");
    const sourceB = makeSource(DOC_NESTED, "source-b.pdf");
    const candidateA = makeSimpleCandidate(DOC_COMPULSORY, "Exam A", 500);
    const candidateB = makeSimpleCandidate(DOC_NESTED, "Exam B", 600);
    const requestedDocIds: string[] = [];

    // 1. Initial extraction of A fails; user selects B in picker; Retry must still request A.
    let phase = 0;
    mockBackend({
      sources: [sourceA, sourceB],
      onExtract: (docId, init) => {
        requestedDocIds.push(docId);
        phase += 1;
        if (phase === 1) {
          return Response.json(
            { error: { code: "INTERNAL_ERROR", message: "Initial A failed." } },
            { status: 500 },
          );
        }
        if (phase === 2) {
          return Response.json({ mode: "offline", candidate: candidateA });
        }
        // Phase 3: Re-extract A fails while B is selected in open picker
        if (phase === 3) {
          return Response.json(
            { error: { code: "INTERNAL_ERROR", message: "Re-extract A failed (1)." } },
            { status: 500 },
          );
        }
        // Phase 4: Repeated retry of A fails
        if (phase === 4) {
          return Response.json(
            { error: { code: "INTERNAL_ERROR", message: "Re-extract A failed (2)." } },
            { status: 500 },
          );
        }
        // Phase 5: Retry of A cancelled by user
        if (phase === 5) {
          const deferred = createDeferredResponse();
          init?.signal?.addEventListener("abort", () => {
            deferred.reject(new DOMException("Aborted", "AbortError"));
          });
          return deferred.promise;
        }
        // Phase 6: Re-extract A fails again so we can test dirty-draft guard + successful retry
        if (phase === 6) {
          return Response.json(
            { error: { code: "INTERNAL_ERROR", message: "Re-extract A failed (3)." } },
            { status: 500 },
          );
        }
        // Phase 7: Successful retry of A
        return Response.json({
          mode: "offline",
          candidate: docId === DOC_COMPULSORY ? candidateA : candidateB,
        });
      },
    });

    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select source-a.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    const initialAlert = await screen.findByRole("alert");
    expect(initialAlert).toHaveTextContent("Blueprint extraction failed for source-a.pdf");
    expect(initialAlert).toHaveTextContent("Initial A failed.");

    // Change picker selection to B without extracting B
    fireEvent.click(screen.getByRole("button", { name: "Select source-b.pdf" }));
    await screen.findByRole("button", { name: "Selected source-b.pdf" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /extract blueprint \(offline\)/i })).toBeEnabled(),
    );

    // Retry must still be visible and request A (not B)
    fireEvent.click(screen.getByRole("button", { name: /retry extraction/i }));
    await screen.findByLabelText("Marks for Q1");
    expect(requestedDocIds).toEqual([DOC_COMPULSORY, DOC_COMPULSORY]);
    expect(
      screen.getByRole("region", { name: "Active blueprint workspace bar" }),
    ).toHaveTextContent("source-a.pdf");

    // 2. Open picker (B remains distinct & selected from step 1), then click Re-extract on active A -> fails
    fireEvent.click(screen.getByRole("button", { name: /change source/i }));
    await screen.findByRole("button", { name: "Selected source-b.pdf" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /extract blueprint \(offline\)/i })).toBeEnabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Re-extract A failed (1).");

    // 3. Click Retry -> must request A (not B), even though picker is open with B selected
    fireEvent.click(screen.getByRole("button", { name: /retry extraction/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Re-extract A failed (2).");
    expect(requestedDocIds).toEqual([
      DOC_COMPULSORY,
      DOC_COMPULSORY,
      DOC_COMPULSORY,
      DOC_COMPULSORY,
    ]);
    // Picker remains distinct with B still selected
    expect(screen.getByRole("button", { name: "Selected source-b.pdf" })).toBeVisible();

    // 4. Retry A and cancel -> requests A, cancellation restores controls without error
    fireEvent.click(screen.getByRole("button", { name: /retry extraction/i }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /cancel extraction/i })).toBeVisible(),
    );
    fireEvent.click(screen.getByRole("button", { name: /cancel extraction/i }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Blueprint extraction was cancelled."),
    );
    expect(requestedDocIds).toHaveLength(5);
    expect(requestedDocIds.at(-1)).toBe(DOC_COMPULSORY);

    // 5. Re-extract A fails again, user edits Q1 to 11, then clicks Retry -> dirty-draft guard fires
    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Re-extract A failed (3).");
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: /retry extraction/i }));
    expect(requestedDocIds).toHaveLength(6); // not yet dispatched before confirmation
    const dialog = screen.getByRole("alertdialog", {
      name: /confirm discarding unsaved draft edits/i,
    });
    expect(dialog).toHaveTextContent("source-a.pdf");
    fireEvent.click(within(dialog).getByRole("button", { name: /discard edits & re-extract/i }));

    // 6. Successful retry restores A (Q1 = 5) and never requested B
    await waitFor(() => expect(screen.getByLabelText("Marks for Q1")).toHaveValue("5"));
    expect(requestedDocIds).toHaveLength(7);
    expect(requestedDocIds.every((id) => id === DOC_COMPULSORY)).toBe(true);
  });

  it("PF063-03: renders invalid choose-N and unequal-optional policies as unresolved in preview while preserving original instructions and valid policies", async () => {
    const source = makeSource(DOC_COMPULSORY, "policy-preview.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Policy Preview Exam",
      structuralSourceReferences: [{ documentId: DOC_COMPULSORY }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          instructions: "Original Section A instruction for review.",
          answeringPolicy: { mode: "all" },
          items: [
            { id: N1, kind: "question", marksHundredths: 1000 },
            { id: N2, kind: "question", marksHundredths: 1000 },
          ],
        },
        {
          id: SEC_B,
          title: "Section B",
          instructions: "Original Section B compulsory instruction.",
          answeringPolicy: { mode: "all" },
          items: [{ id: N3, kind: "question", marksHundredths: 1500 }],
        },
      ],
      extractionIssues: [],
    });

    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select policy-preview.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));

    // Change 2-question Section A to Optional — choose 2 (invalid because 2 >= 2)
    const secA = await screen.findByRole("region", { name: "Section A" });
    fireEvent.change(within(secA).getByLabelText("Answering policy"), {
      target: { value: "choose" },
    });
    fireEvent.change(within(secA).getByLabelText("Required count for Section A"), {
      target: { value: "2" },
    });

    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const preview = screen.getByRole("region", { name: "Blueprint structure preview" });

    // Must NOT render invalid "Optional — answer any 2 of 2"
    expect(within(preview).queryByText(/optional — answer any 2 of 2/i)).not.toBeInTheDocument();
    expect(within(preview).getByText(/answering policy unresolved/i)).toBeVisible();
    expect(within(preview).getByText(/cannot require 2 of 2 items/i)).toBeVisible();
    expect(within(preview).getByText("Original Section A instruction for review.")).toBeVisible();
    expect(within(preview).getAllByText(/required: indeterminate/i).length).toBeGreaterThanOrEqual(
      1,
    );
    // Valid compulsory Section B still renders cleanly
    expect(within(preview).getByText("Compulsory — answer all questions")).toBeVisible();

    // Change to choose 1 with unequal marks (10 vs 5) -> still unresolved in preview
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    const secAAgain = screen.getByRole("region", { name: "Section A" });
    fireEvent.change(within(secAAgain).getByLabelText("Required count for Section A"), {
      target: { value: "1" },
    });
    fireEvent.change(within(secAAgain).getByLabelText("Marks for Q2"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const previewUnequal = screen.getByRole("region", { name: "Blueprint structure preview" });
    expect(
      within(previewUnequal).queryByText(/optional — answer any 1 of 2/i),
    ).not.toBeInTheDocument();
    expect(within(previewUnequal).getByText(/answering policy unresolved/i)).toBeVisible();
    expect(within(previewUnequal).getByText(/must have equal total marks/i)).toBeVisible();
    expect(
      within(previewUnequal).getByText("Original Section A instruction for review."),
    ).toBeVisible();

    // Equalize Q2 back to 10 -> valid choose 1 of 2 renders cleanly with Required: 10 marks
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    fireEvent.change(screen.getByLabelText("Marks for Q2"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const previewValid = screen.getByRole("region", { name: "Blueprint structure preview" });
    expect(within(previewValid).getByText("Optional — answer any 1 of 2")).toBeVisible();
    expect(within(previewValid).getByText("Required: 10 marks")).toBeVisible();
    expect(
      within(previewValid).queryByText(/answering policy unresolved/i),
    ).not.toBeInTheDocument();
  });

  it("PF063-02: ignores stale abort-ignoring extraction responses and failures after cancellation", async () => {
    const sourceA = makeSource(DOC_COMPULSORY, "source-a.pdf");
    const sourceB = makeSource(DOC_NESTED, "source-b.pdf");
    const candidateA = makeSimpleCandidate(DOC_COMPULSORY, "Exam A", 500);
    const staleCandidateA = makeSimpleCandidate(DOC_COMPULSORY, "Stale Exam A", 9900);
    const staleDeferreds: Array<ReturnType<typeof createDeferredResponse>> = [];

    let call = 0;
    mockBackend({
      sources: [sourceA, sourceB],
      onExtract: () => {
        call += 1;
        if (call === 1) {
          return Response.json({ mode: "offline", candidate: candidateA });
        }
        // Intentionally do NOT listen to init.signal to simulate a non-aborting late response
        const deferred = createDeferredResponse();
        staleDeferreds.push(deferred);
        return deferred.promise;
      },
    });

    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select source-a.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    await screen.findByLabelText("Marks for Q1");

    // Start re-extract (call 2), cancel immediately, edit Q1 to 12, then settle call 2 late
    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    fireEvent.click(await screen.findByRole("button", { name: /cancel extraction/i }));
    await waitFor(() => expect(screen.getByLabelText("Marks for Q1")).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Marks for Q1"), { target: { value: "12" } });

    staleDeferreds[0]!.resolve(Response.json({ mode: "offline", candidate: staleCandidateA }));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getByLabelText("Marks for Q1")).toHaveValue("12");
    expect(screen.getByLabelText(/examination title/i)).toHaveValue("Exam A");

    // Start switching to source B (call 3, confirm discard), cancel, then reject call 3 late
    fireEvent.click(screen.getByRole("button", { name: /change source/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Select source-b.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    fireEvent.click(
      within(
        screen.getByRole("alertdialog", { name: /confirm discarding unsaved draft edits/i }),
      ).getByRole("button", { name: /discard edits & extract/i }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /cancel extraction/i }));
    await waitFor(() => expect(screen.getByLabelText("Marks for Q1")).toBeEnabled());

    staleDeferreds[1]!.reject(new Error("Late network error"));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Marks for Q1")).toHaveValue("12");
    expect(
      screen.getByRole("region", { name: "Active blueprint workspace bar" }),
    ).toHaveTextContent("source-a.pdf");
  });

  it("PF063-03 & findings labels: shows Unresolved in section totals, unset policy in preview, and historical record distinction", async () => {
    const source = makeSource(DOC_COMPULSORY, "labels-and-totals.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Labels Exam",
      structuralSourceReferences: [{ documentId: DOC_COMPULSORY }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          instructions: "Answer the compulsory pair or wait for clarification.",
          items: [
            { id: N1, kind: "question", marksHundredths: 1000 },
            { id: N2, kind: "question", marksHundredths: 1000 },
          ],
        },
      ],
      extractionIssues: [
        {
          code: "UNSUPPORTED_OPTIONAL_PATTERN",
          severity: "blocking",
          message: "Answering policy could not be determined.",
          targetId: SEC_A,
        },
      ],
    });

    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select labels-and-totals.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    await screen.findByRole("region", { name: "Section A" });

    // Historical extraction findings vs live working-draft checks distinction
    const checks = screen.getByRole("region", { name: "Working-draft validation checks" });
    expect(within(checks).getByText(/live checks on your current working draft/i)).toBeVisible();
    const findings = screen.getByRole("region", { name: "Extraction review findings" });
    expect(within(findings).getByText("Historical record")).toBeVisible();
    expect(
      within(findings).getByText(/historical snapshot recorded during offline extraction/i),
    ).toBeVisible();

    // Unset policy in Section totals -> Unset; in Preview -> unresolved + original instructions
    const totals = screen.getByRole("region", { name: "Section mark totals" });
    expect(within(totals).getByText("Unset")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const preview = screen.getByRole("region", { name: "Blueprint structure preview" });
    expect(within(preview).getByText("Answering policy unresolved")).toBeVisible();
    expect(within(preview).getByText("Original section instructions (for review)")).toBeVisible();
    expect(
      within(preview).getByText("Answer the compulsory pair or wait for clarification."),
    ).toBeVisible();

    // Switch to invalid choose 2 of 2 -> Section totals shows Unresolved (not Choose 2 of 2)
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    const secA = screen.getByRole("region", { name: "Section A" });
    fireEvent.change(within(secA).getByLabelText("Answering policy"), {
      target: { value: "choose" },
    });
    fireEvent.change(within(secA).getByLabelText("Required count for Section A"), {
      target: { value: "2" },
    });
    const totalsAfter = screen.getByRole("region", { name: "Section mark totals" });
    expect(within(totalsAfter).getByText("Unresolved")).toBeVisible();
    expect(within(totalsAfter).queryByText("Choose 2 of 2")).not.toBeInTheDocument();
  });

  it("supports arrow-key, Home, and End navigation in the workspace tablist", async () => {
    const source = makeSource(DOC_COMPULSORY, "tabs.pdf");
    const candidate = makeSimpleCandidate(DOC_COMPULSORY, "Tabs Exam", 500);
    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select tabs.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));

    const reviewTab = await screen.findByRole("tab", { name: /review & edit/i });
    const previewTab = screen.getByRole("tab", { name: /blueprint preview/i });
    const sourceTab = screen.getByRole("tab", { name: /source evidence/i });

    expect(reviewTab).toHaveAttribute("tabindex", "0");
    expect(previewTab).toHaveAttribute("tabindex", "-1");
    expect(sourceTab).toHaveAttribute("tabindex", "-1");

    reviewTab.focus();
    fireEvent.keyDown(reviewTab, { key: "ArrowRight" });
    expect(previewTab).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(previewTab);

    fireEvent.keyDown(previewTab, { key: "ArrowRight" });
    expect(sourceTab).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(sourceTab);

    fireEvent.keyDown(sourceTab, { key: "ArrowRight" });
    expect(reviewTab).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(reviewTab);

    fireEvent.keyDown(reviewTab, { key: "ArrowLeft" });
    expect(sourceTab).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(sourceTab);

    fireEvent.keyDown(sourceTab, { key: "Home" });
    expect(reviewTab).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(reviewTab, { key: "End" });
    expect(sourceTab).toHaveAttribute("aria-selected", "true");
  });
});

describe("ExamPage — PF-06.3-R2 regressions", () => {
  it("PF063-03 (R2 A & B): preserves immutable original extracted instructions when working-draft instructions are edited or cleared", async () => {
    const source = makeSource(DOC_COMPULSORY, "instructions-r2.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Instructions Preservation Exam",
      structuralSourceReferences: [{ documentId: DOC_COMPULSORY }],
      sections: [
        {
          id: SEC_A,
          title: "Section A",
          instructions: "Original Section A extracted instruction.",
          answeringPolicy: { mode: "all" },
          items: [
            { id: N1, kind: "question", marksHundredths: 1000 },
            { id: N2, kind: "question", marksHundredths: 1000 },
          ],
        },
        {
          id: SEC_B,
          title: "Section B",
          items: [{ id: N3, kind: "question", marksHundredths: 1500 }],
        },
      ],
      extractionIssues: [],
    });

    mockBackend({
      sources: [source],
      onExtract: () => Response.json({ mode: "offline", candidate }),
    });
    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select instructions-r2.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));

    // Make Section A unresolved (choose 2 of 2) while leaving instructions unchanged first
    const secA = await screen.findByRole("region", { name: "Section A" });
    fireEvent.change(within(secA).getByLabelText("Answering policy"), {
      target: { value: "choose" },
    });
    fireEvent.change(within(secA).getByLabelText("Required count for Section A"), {
      target: { value: "2" },
    });

    // Unedited: original instruction appears once with no duplicate working-draft block;
    // Section B (no extracted instructions, unresolved unset) has no fabricated original block.
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const previewInitial = screen.getByRole("region", { name: "Blueprint structure preview" });
    expect(
      within(previewInitial).getAllByText("Original section instructions (for review)"),
    ).toHaveLength(1);
    expect(
      within(previewInitial).getAllByText("Original Section A extracted instruction."),
    ).toHaveLength(1);
    expect(
      within(previewInitial).queryByText("Working-draft section instructions (edited)"),
    ).not.toBeInTheDocument();

    // Case A: Edit Section A working-draft instructions (and enter instructions on instructionless Section B)
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    const secAEdit = screen.getByRole("region", { name: "Section A" });
    fireEvent.change(within(secAEdit).getByLabelText(/section instructions/i), {
      target: { value: "Educator revised Section A guidance." },
    });
    const secBEdit = screen.getByRole("region", { name: "Section B" });
    fireEvent.change(within(secBEdit).getByLabelText(/section instructions/i), {
      target: { value: "Educator added Section B guidance." },
    });

    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const previewEdited = screen.getByRole("region", { name: "Blueprint structure preview" });
    const previewSectionsEdited = previewEdited.querySelectorAll("section");
    expect(previewSectionsEdited).toHaveLength(2);

    const previewSecAEdited = previewSectionsEdited[0]!;
    expect(
      within(previewSecAEdited).getByText("Original section instructions (for review)"),
    ).toBeVisible();
    expect(
      within(previewSecAEdited).getByText("Original Section A extracted instruction."),
    ).toBeVisible();
    expect(
      within(previewSecAEdited).getByText("Working-draft section instructions (edited)"),
    ).toBeVisible();
    expect(
      within(previewSecAEdited).getByText("Educator revised Section A guidance."),
    ).toBeVisible();
    expect(within(previewSecAEdited).getByText(/cannot require 2 of 2 items/i)).toBeVisible();
    expect(within(previewSecAEdited).getByText("Required: Indeterminate")).toBeVisible();

    // Section B originally had no extracted instructions -> must NOT show Original label
    const previewSecBEdited = previewSectionsEdited[1]!;
    expect(
      within(previewSecBEdited).queryByText("Original section instructions (for review)"),
    ).not.toBeInTheDocument();
    expect(
      within(previewSecBEdited).getByText("Working-draft section instructions (edited)"),
    ).toBeVisible();
    expect(within(previewSecBEdited).getByText("Educator added Section B guidance.")).toBeVisible();

    // Case B: Clear Section A working-draft instructions -> original extracted instructions still remain
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    const secAClear = screen.getByRole("region", { name: "Section A" });
    fireEvent.change(within(secAClear).getByLabelText(/section instructions/i), {
      target: { value: "   " },
    });

    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const previewCleared = screen.getByRole("region", { name: "Blueprint structure preview" });
    const previewSecACleared = previewCleared.querySelectorAll("section")[0]!;
    expect(
      within(previewSecACleared).getByText("Original section instructions (for review)"),
    ).toBeVisible();
    expect(
      within(previewSecACleared).getByText("Original Section A extracted instruction."),
    ).toBeVisible();
    expect(
      within(previewSecACleared).queryByText("Working-draft section instructions (edited)"),
    ).not.toBeInTheDocument();
    expect(
      within(previewSecACleared).queryByText("Educator revised Section A guidance."),
    ).not.toBeInTheDocument();

    // Valid policy preview behavior preserved: switch Section A back to compulsory with edited text
    fireEvent.click(screen.getByRole("tab", { name: /review & edit/i }));
    const secAValid = screen.getByRole("region", { name: "Section A" });
    fireEvent.change(within(secAValid).getByLabelText("Answering policy"), {
      target: { value: "all" },
    });
    fireEvent.change(within(secAValid).getByLabelText(/section instructions/i), {
      target: { value: "Compulsory educator instructions." },
    });
    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const previewValid = screen.getByRole("region", { name: "Blueprint structure preview" });
    const previewSecAValid = previewValid.querySelectorAll("section")[0]!;
    expect(within(previewSecAValid).getByText("Compulsory — answer all questions")).toBeVisible();
    expect(within(previewSecAValid).getByText("Compulsory educator instructions.")).toBeVisible();
    expect(
      within(previewSecAValid).queryByText("Original section instructions (for review)"),
    ).not.toBeInTheDocument();
    expect(
      within(previewSecAValid).queryByText("Original Section A extracted instruction."),
    ).not.toBeInTheDocument();
  });

  it("PF063-03 (R2 C & D): resolves original instructions by stable section ID across reorder/rename and never fabricates them for newly added sections", async () => {
    const source = makeSource(DOC_COMPULSORY, "reorder-rename-r2.pdf");
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: CAND_ID,
      title: "Reorder & Rename Exam",
      structuralSourceReferences: [{ documentId: DOC_COMPULSORY }],
      sections: [
        {
          id: SEC_A,
          title: "Alpha Section",
          instructions: "Extracted instructions for Alpha.",
          items: [
            { id: N1, kind: "question", marksHundredths: 1000 },
            { id: N2, kind: "question", marksHundredths: 1000 },
          ],
        },
        {
          id: SEC_B,
          title: "Beta Section",
          instructions: "Extracted instructions for Beta.",
          items: [
            { id: N3, kind: "question", marksHundredths: 1000 },
            { id: N4, kind: "question", marksHundredths: 1000 },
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
    fireEvent.click(await screen.findByRole("button", { name: "Select reorder-rename-r2.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));

    // Edit Alpha's instructions, clear Beta's instructions
    const alphaRegion = await screen.findByRole("region", { name: "Alpha Section" });
    fireEvent.change(within(alphaRegion).getByLabelText(/section instructions/i), {
      target: { value: "Edited Alpha working draft note." },
    });
    const betaRegion = screen.getByRole("region", { name: "Beta Section" });
    fireEvent.change(within(betaRegion).getByLabelText(/section instructions/i), {
      target: { value: "" },
    });

    // Case C: Move Beta above Alpha, then swap titles so Beta is now titled "Alpha Section"
    fireEvent.click(screen.getByRole("button", { name: "Move Beta Section up" }));
    fireEvent.change(screen.getByLabelText("Title for Section 1"), {
      target: { value: "Alpha Section" },
    });
    fireEvent.change(screen.getByLabelText("Title for Section 2"), {
      target: { value: "Beta Section" },
    });

    // Case D: Add a brand-new section with an unresolved policy and educator-authored instructions
    fireEvent.click(screen.getByRole("button", { name: /add section/i }));
    const addedSection = screen.getByRole("region", { name: "Section C" });
    fireEvent.change(within(addedSection).getByLabelText("Answering policy"), {
      target: { value: "unset" },
    });
    fireEvent.change(within(addedSection).getByLabelText(/section instructions/i), {
      target: { value: "Brand-new educator instructions for Section C." },
    });

    fireEvent.click(screen.getByRole("tab", { name: /blueprint preview/i }));
    const preview = screen.getByRole("region", { name: "Blueprint structure preview" });
    const sections = preview.querySelectorAll("section");
    expect(sections).toHaveLength(3);

    // Position 1 (originally SEC_B, now titled "Alpha Section") -> still tied to Beta's extracted instructions
    const first = sections[0]!;
    expect(within(first).getByRole("heading", { name: "Alpha Section" })).toBeVisible();
    expect(within(first).getByText("Original section instructions (for review)")).toBeVisible();
    expect(within(first).getByText("Extracted instructions for Beta.")).toBeVisible();
    expect(within(first).queryByText("Extracted instructions for Alpha.")).not.toBeInTheDocument();
    expect(
      within(first).queryByText("Working-draft section instructions (edited)"),
    ).not.toBeInTheDocument();

    // Position 2 (originally SEC_A, now titled "Beta Section") -> still tied to Alpha's extracted + edited instructions
    const second = sections[1]!;
    expect(within(second).getByRole("heading", { name: "Beta Section" })).toBeVisible();
    expect(within(second).getByText("Original section instructions (for review)")).toBeVisible();
    expect(within(second).getByText("Extracted instructions for Alpha.")).toBeVisible();
    expect(within(second).getByText("Working-draft section instructions (edited)")).toBeVisible();
    expect(within(second).getByText("Edited Alpha working draft note.")).toBeVisible();
    expect(within(second).queryByText("Extracted instructions for Beta.")).not.toBeInTheDocument();

    // Position 3 (newly added Section C) -> only working-draft instructions, NEVER original extracted instructions
    const third = sections[2]!;
    expect(within(third).getByRole("heading", { name: "Section C" })).toBeVisible();
    expect(
      within(third).queryByText("Original section instructions (for review)"),
    ).not.toBeInTheDocument();
    expect(within(third).getByText("Working-draft section instructions (edited)")).toBeVisible();
    expect(within(third).getByText("Brand-new educator instructions for Section C.")).toBeVisible();
    expect(within(third).queryByText("Extracted instructions for Alpha.")).not.toBeInTheDocument();
    expect(within(third).queryByText("Extracted instructions for Beta.")).not.toBeInTheDocument();
  });

  it("PF-06.3-R2 accessibility: moves focus to Review tab when extraction completes with focus on Preview tab without stealing focus elsewhere", async () => {
    const source = makeSource(DOC_COMPULSORY, "focus-r2.pdf");
    const candidate1 = makeSimpleCandidate(DOC_COMPULSORY, "Focus Exam 1", 500);
    const candidate2 = makeSimpleCandidate(DOC_COMPULSORY, "Focus Exam 2", 600);
    const candidate3 = makeSimpleCandidate(DOC_COMPULSORY, "Focus Exam 3", 700);
    const pending: Array<ReturnType<typeof createDeferredResponse>> = [];

    let calls = 0;
    mockBackend({
      sources: [source],
      onExtract: () => {
        calls += 1;
        if (calls === 1) {
          return Response.json({ mode: "offline", candidate: candidate1 });
        }
        const deferred = createDeferredResponse();
        pending.push(deferred);
        return deferred.promise;
      },
    });

    renderExamPage();
    fireEvent.click(await screen.findByRole("button", { name: "Select focus-r2.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: /extract blueprint \(offline\)/i }));
    await screen.findByLabelText("Marks for Q1");

    // Start re-extract, switch to Preview tab and keep focus on Preview tab while pending
    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    const reviewTab = screen.getByRole("tab", { name: /review & edit/i });
    const previewTab = screen.getByRole("tab", { name: /blueprint preview/i });
    previewTab.focus();
    fireEvent.click(previewTab);
    expect(previewTab).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(previewTab);

    // Resolve extraction -> selects Review tab AND moves focus from Preview tab to Review tab
    pending[0]!.resolve(Response.json({ mode: "offline", candidate: candidate2 }));
    await waitFor(() => {
      expect(reviewTab).toHaveAttribute("aria-selected", "true");
      expect(reviewTab).toHaveAttribute("tabindex", "0");
      expect(document.activeElement).toBe(reviewTab);
    });

    // Start another re-extract while focus is on an unrelated control (Details button, not a tab)
    fireEvent.click(screen.getByRole("button", { name: /re-extract/i }));
    const detailsButton = screen.getAllByRole("button", { name: /^details$/i })[0]!;
    detailsButton.focus();
    expect(document.activeElement).toBe(detailsButton);

    // Resolve extraction -> must NOT steal focus onto Review tab
    pending[1]!.resolve(Response.json({ mode: "offline", candidate: candidate3 }));
    await waitFor(() => {
      expect(screen.getByLabelText("Marks for Q1")).toHaveValue("7");
    });
    expect(document.activeElement).toBe(detailsButton);
  });
});
