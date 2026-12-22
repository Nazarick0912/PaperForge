import { expect, it } from "vitest";
import { createWorkingDraftFromCandidate, ExamBlueprintCandidateSchema } from "@paperforge/shared";
import { evaluateWorkingDraft, hydrateWorkingDraftFromRecord } from "./blueprint-draft";

it.each([
  ["all", 1000, "The paper states 10 marks, which matches this plan."],
  [
    "choose",
    1000,
    "The paper states 10 marks, which matches the offered total. Check which total the paper means.",
  ],
  [
    "choose",
    500,
    "The paper states 5 marks, which matches the required total. Check which total the paper means.",
  ],
  ["choose", 700, "The paper states 7 marks. This plan offers 10 marks and requires 5 marks."],
] as const)(
  "explains an unspecified printed total under the %s rule (%i hundredths)",
  (mode, marksHundredths, detail) => {
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: crypto.randomUUID(),
      title: "Graph theory",
      structuralSourceReferences: [],
      statedTotals: [{ marksHundredths, basis: "unknown" }],
      sections: [
        {
          id: crypto.randomUUID(),
          title: "Section A",
          answeringPolicy: mode === "all" ? { mode } : { mode, requiredCount: 1 },
          items: Array.from({ length: 2 }, () => ({
            id: crypto.randomUUID(),
            kind: "question",
            marksHundredths: 500,
          })),
        },
      ],
      extractionIssues: [],
    });
    const draft = hydrateWorkingDraftFromRecord(
      createWorkingDraftFromCandidate(candidate),
      candidate,
    );
    const evaluation = evaluateWorkingDraft(draft, candidate);
    expect(
      evaluation.statedTotalChecksByOwnerId.get(candidate.id)?.map((check) => check.detail),
    ).toEqual([detail]);
  },
);
