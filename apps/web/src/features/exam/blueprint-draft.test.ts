import { expect, it } from "vitest";
import { createWorkingDraftFromCandidate, ExamBlueprintCandidateSchema } from "@paperforge/shared";
import { computeDerivedLabels, evaluateWorkingDraft } from "./blueprint-draft";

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
    const draft = createWorkingDraftFromCandidate(candidate);
    const evaluation = evaluateWorkingDraft(draft, candidate);
    expect(
      evaluation.statedTotalChecksByOwnerId.get(candidate.id)?.map((check) => check.detail),
    ).toEqual([detail]);
  },
);

it.each([
  ["Section A: Foundations", "Section A: Foundations"],
  ["Foundations", "Section 1 · Foundations"],
  [undefined, "Section 1"],
])("names a section titled %s once in review headings", (title, label) => {
  const id = crypto.randomUUID();
  const labels = computeDerivedLabels({
    id: crypto.randomUUID(),
    title: "Graph theory",
    sections: [{ id, title, items: [] }],
  });
  expect(labels.get(id)?.fullLabel).toBe(label);
});

it("tells apart two sections with the same printed title", () => {
  const sections = [crypto.randomUUID(), crypto.randomUUID()].map((id) => ({
    id,
    title: "Section A: Stats",
    items: [],
  }));
  const labels = computeDerivedLabels({ id: crypto.randomUUID(), title: "Test", sections });
  expect(sections.map(({ id }) => labels.get(id)?.fullLabel)).toEqual([
    "Section A: Stats",
    "Section 2 · Section A: Stats",
  ]);
});
