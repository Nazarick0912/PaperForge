import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AssessmentSchema,
  type Assessment,
  type ConfirmedExamBlueprintSummary,
  type ExamAssessment,
  type GeneratedExamAssessmentSummary,
  type QuizAssessment,
} from "@paperforge/shared";
import { AppRouter } from "../app/router";

const EXAM_ID = "11111111-1111-4111-8111-111111111111";
const BLUEPRINT_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const LECTURE_ID = "44444444-4444-4444-8444-444444444444";
const SECTION_ID = "55555555-5555-4555-8555-555555555555";
const Q1_ID = "66666666-6666-4666-8666-666666666666";
const Q2_ID = "77777777-7777-4777-8777-777777777777";
const QUIZ_ID = "88888888-8888-4888-8888-888888888888";
const QUIZ_Q1_ID = "99999999-9999-4999-8999-999999999999";
const QUIZ_Q2_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MISSING_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeGeneratedExam(): ExamAssessment {
  return {
    id: EXAM_ID,
    kind: "exam",
    title: "[Deterministic mock] Distributed Systems Final",
    blueprintId: BLUEPRINT_ID,
    sourceReferences: [{ documentId: LECTURE_ID }],
    sections: [
      {
        id: SECTION_ID,
        title: "Section A: Consensus",
        answeringPolicy: { mode: "all" },
        items: [
          {
            id: Q1_ID,
            kind: "question",
            marksHundredths: 1000,
            prompt: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [{ type: "text", text: "Define Raft leader election." }],
                },
              ],
            },
            sourceReferences: [{ documentId: LECTURE_ID }],
            marking: {
              mode: "descriptive",
              modelAnswer: {
                blocks: [
                  { type: "paragraph", inlines: [{ type: "text", text: "Raft model answer." }] },
                ],
              },
              guidance: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Raft marking guidance." }],
                  },
                ],
              },
            },
          },
          {
            id: Q2_ID,
            kind: "question",
            marksHundredths: 1000,
            prompt: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [{ type: "text", text: "Explain log replication." }],
                },
              ],
            },
            sourceReferences: [{ documentId: LECTURE_ID }],
            marking: {
              mode: "descriptive",
              modelAnswer: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Log replication answer." }],
                  },
                ],
              },
              guidance: {
                blocks: [
                  {
                    type: "paragraph",
                    inlines: [{ type: "text", text: "Log replication guidance." }],
                  },
                ],
              },
            },
          },
        ],
      },
    ],
  };
}

function makeUnprotectedQuiz(): QuizAssessment {
  return {
    id: QUIZ_ID,
    kind: "quiz",
    title: "Networking Quick Check",
    sourceReferences: [],
    questions: [
      {
        id: QUIZ_Q1_ID,
        kind: "trueFalse",
        marksHundredths: 100,
        prompt: {
          blocks: [
            { type: "paragraph", inlines: [{ type: "text", text: "TCP is connection-oriented." }] },
          ],
        },
        sourceReferences: [],
        correctAnswer: true,
        explanation: {
          blocks: [
            {
              type: "paragraph",
              inlines: [{ type: "text", text: "TCP performs a three-way handshake." }],
            },
          ],
        },
      },
      {
        id: QUIZ_Q2_ID,
        kind: "trueFalse",
        marksHundredths: 100,
        prompt: {
          blocks: [
            {
              type: "paragraph",
              inlines: [{ type: "text", text: "UDP guarantees ordered delivery." }],
            },
          ],
        },
        sourceReferences: [],
        correctAnswer: false,
        explanation: {
          blocks: [
            { type: "paragraph", inlines: [{ type: "text", text: "UDP is connectionless." }] },
          ],
        },
      },
    ],
  };
}

function makeSummary(exam: ExamAssessment): GeneratedExamAssessmentSummary {
  return {
    assessmentId: exam.id,
    blueprintId: exam.blueprintId,
    title: exam.title,
    isMockGenerated: true,
    sectionCount: exam.sections.length,
    leafCount: 2,
    offeredMarksHundredths: 2000,
    requiredMarksHundredths: 2000,
    instructionalSourceCount: 1,
  };
}

const CONFIRMED_BLUEPRINT_SUMMARY: ConfirmedExamBlueprintSummary = {
  blueprintId: BLUEPRINT_ID,
  draftId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  draftRevision: 1,
  sourceDocumentId: SOURCE_ID,
  sourceFileName: "past-exam-2025.pdf",
  originalCandidateId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  title: "Distributed Systems Final",
  sectionCount: 1,
  leafCount: 2,
  offeredMarksHundredths: 2000,
  requiredMarksHundredths: 2000,
  confirmedAt: "2026-12-21T09:00:00.000Z",
};

function installMockBackend(initialAssessments: Assessment[], provenanceProtectedIds: Set<string>) {
  const store = new Map<string, Assessment>(
    initialAssessments.map((item) => [item.id.toLowerCase(), structuredClone(item)]),
  );

  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url === "/api/v1/sources") return Response.json({ sources: [] });
    if (url === `/api/v1/sources/${LECTURE_ID}`) {
      return Response.json({
        source: {
          id: LECTURE_ID,
          fileName: "lecture-consensus.pdf",
          format: "pdf",
          status: "ready",
          segments: [],
          warnings: [],
        },
      });
    }
    if (url === "/api/v1/exams/blueprint-drafts") return Response.json({ drafts: [] });
    if (url === "/api/v1/exams/blueprints") {
      return Response.json({ blueprints: [CONFIRMED_BLUEPRINT_SUMMARY] });
    }
    if (url === "/api/v1/exams/assessments") {
      const exams = [...store.values()].filter((a): a is ExamAssessment => a.kind === "exam");
      return Response.json({ assessments: exams.map(makeSummary) });
    }
    if (url.startsWith("/api/v1/exams/assessments/")) {
      const id = url.split("/").at(-1)!.toLowerCase();
      const found = store.get(id);
      if (!found || found.kind !== "exam") {
        return Response.json(
          { error: { code: "NOT_FOUND", message: "Not found." } },
          { status: 404 },
        );
      }
      return Response.json({
        assessment: found,
        summary: makeSummary(found),
        confirmation: CONFIRMED_BLUEPRINT_SUMMARY,
      });
    }
    if (url === "/api/v1/assessments" && method === "GET") {
      return Response.json(
        [...store.values()].map((item) => ({
          id: item.id,
          title: item.title,
          kind: item.kind,
          course: null,
          subject: null,
          createdAt: null,
          updatedAt: null,
          totalMarks: item.kind === "exam" ? 20 : 2,
          questionCount:
            item.kind === "exam" ? item.sections[0]!.items.length : item.questions.length,
        })),
      );
    }
    if (url.startsWith("/api/v1/assessments/")) {
      const id = url.slice("/api/v1/assessments/".length).toLowerCase();
      if (method === "GET") {
        const found = store.get(id);
        if (!found) {
          return Response.json(
            { error: { code: "NOT_FOUND", message: "Assessment not found." } },
            { status: 404 },
          );
        }
        return Response.json(found);
      }
      if (method === "PUT") {
        const parsed = AssessmentSchema.parse(JSON.parse(String(init?.body)));
        store.set(parsed.id.toLowerCase(), parsed);
        return Response.json(parsed);
      }
      if (method === "DELETE") {
        if (provenanceProtectedIds.has(id)) {
          return Response.json(
            {
              error: {
                code: "HTTP_ERROR",
                message:
                  "Cannot delete this examination because it is linked to immutable generation provenance.",
              },
            },
            { status: 409 },
          );
        }
        if (!store.delete(id)) {
          return Response.json(
            { error: { code: "NOT_FOUND", message: "Assessment not found." } },
            { status: 404 },
          );
        }
        return new Response(null, { status: 204 });
      }
    }
    throw new Error(`Unexpected fetch ${method} ${url}`);
  });

  return { store, fetchMock };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Module 1 -> Module 3 handoff and integrated editor flows", () => {
  it("INT-001: opens the exact persisted exam via /editor/<id>, edits and reorders preserving IDs & marking, saves, and reloads", async () => {
    const exam = makeGeneratedExam();
    const { store, fetchMock } = installMockBackend([exam], new Set([EXAM_ID]));

    const firstRender = render(
      <MemoryRouter initialEntries={[`/exam?assessment=${EXAM_ID}`]}>
        <AppRouter />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: exam.title })).toBeVisible();
    expect(screen.queryByText(/currently under development/i)).not.toBeInTheDocument();

    const handoffLink = screen.getByRole("link", {
      name: /open in assessment editor \(module 3\)/i,
    });
    expect(handoffLink).toHaveAttribute("href", `/editor/${EXAM_ID}`);

    // Click handoff link -> opens exact persisted exam directly without duplicating
    fireEvent.click(handoffLink);
    const titleInput = await screen.findByLabelText("Assessment title");
    expect(titleInput).toHaveValue(exam.title);
    expect(store.size).toBe(1);

    // Edit title and reorder Q1 down -> Q2 moves to index 0, Q1 moves to index 1 with its own marking
    fireEvent.change(titleInput, { target: { value: "Distributed Systems Final (Edited)" } });
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");

    const persisted = store.get(EXAM_ID);
    expect(persisted?.kind).toBe("exam");
    if (persisted?.kind === "exam") {
      expect(persisted.id).toBe(EXAM_ID);
      expect(persisted.blueprintId).toBe(BLUEPRINT_ID);
      expect(persisted.sourceReferences).toEqual([{ documentId: LECTURE_ID }]);
      expect(persisted.sections[0]!.items.map((item) => item.id)).toEqual([Q2_ID, Q1_ID]);
      const movedQ1 = persisted.sections[0]!.items[1]!;
      if (movedQ1.kind === "question" && movedQ1.marking.mode === "descriptive") {
        expect(JSON.stringify(movedQ1.marking.guidance)).toContain("Raft marking guidance.");
      }
    }

    // Reload directly at /editor/<id> -> loads updated persisted title
    firstRender.unmount();
    render(
      <MemoryRouter initialEntries={[`/editor/${EXAM_ID}`]}>
        <AppRouter />
      </MemoryRouter>,
    );
    expect(await screen.findByDisplayValue("Distributed Systems Final (Edited)")).toBeVisible();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/dev/seed"))).toBe(false);
  });

  it("INT-001: shows clear error feedback for missing or invalid assessment routes", async () => {
    installMockBackend([], new Set());

    const missingRender = render(
      <MemoryRouter initialEntries={[`/editor/${MISSING_ID}`]}>
        <AppRouter />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Assessment not found.");
    expect(screen.getByRole("link", { name: /all drafts/i })).toHaveAttribute("href", "/editor");
    missingRender.unmount();

    render(
      <MemoryRouter initialEntries={["/editor/not-a-uuid"]}>
        <AppRouter />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid assessment ID.");
  });

  it("INT-003: shows clear conflict feedback when deleting a provenance-linked exam and still deletes unprotected quizzes", async () => {
    const exam = makeGeneratedExam();
    const quiz = makeUnprotectedQuiz();
    const { store } = installMockBackend([exam, quiz], new Set([EXAM_ID]));
    vi.spyOn(window, "confirm").mockReturnValue(true);

    render(
      <MemoryRouter initialEntries={["/editor"]}>
        <AppRouter />
      </MemoryRouter>,
    );

    expect(await screen.findByText(exam.title)).toBeVisible();
    expect(screen.getByText(quiz.title)).toBeVisible();

    // Deleting provenance-linked exam shows 409 conflict message and preserves exam
    fireEvent.click(screen.getByRole("button", { name: `Delete ${exam.title}` }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /cannot delete this examination because it is linked to immutable generation provenance/i,
    );
    expect(screen.getByText(exam.title)).toBeVisible();
    expect(store.has(EXAM_ID)).toBe(true);

    // Deleting unprotected quiz succeeds and removes it from the list
    fireEvent.click(screen.getByRole("button", { name: `Delete ${quiz.title}` }));
    await waitFor(() => {
      expect(screen.queryByText(quiz.title)).not.toBeInTheDocument();
    });
    expect(store.has(QUIZ_ID)).toBe(false);
    expect(screen.getByText(exam.title)).toBeVisible();
  });

  it("opens, edits, and saves a supported quiz assessment directly in the unified editor", async () => {
    const quiz = makeUnprotectedQuiz();
    const { store } = installMockBackend([quiz], new Set());

    render(
      <MemoryRouter initialEntries={[`/editor/${QUIZ_ID}`]}>
        <AppRouter />
      </MemoryRouter>,
    );

    const titleInput = await screen.findByDisplayValue(quiz.title);
    fireEvent.change(titleInput, { target: { value: "Networking Quick Check (v2)" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");

    expect(store.get(QUIZ_ID)?.title).toBe("Networking Quick Check (v2)");
  });
});
