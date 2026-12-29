import { expect, it, onTestFinished, vi } from "vitest";
import { createWorkingDraftFromCandidate, ExamBlueprintCandidateSchema } from "@paperforge/shared";
import {
  computeDerivedLabels,
  evaluateWorkingDraft,
  moveDraftGroupChild,
  splitDraftLeafIntoGroup,
  updateDraftLeaf,
  type BlueprintWorkingDraft,
  type DraftNode,
} from "./blueprint-draft";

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

it("splits, moves and edits nested parts only in the named section", () => {
  const uid = () => crypto.randomUUID();
  const [sectionId, otherId, groupId, partId] = [uid(), uid(), uid(), uid()] as const;
  const [firstId, secondId] = [uid(), uid()] as const;
  const question = (marksHundredths: number, id = uid()) =>
    ({ id, kind: "question", marksHundredths }) as const;
  const answeringPolicy = { mode: "all" };
  const children = [question(500, partId), question(100)];
  const draft = createWorkingDraftFromCandidate(
    ExamBlueprintCandidateSchema.parse({
      id: uid(),
      title: "Paper",
      structuralSourceReferences: [],
      sections: [
        { id: sectionId, answeringPolicy, items: [{ id: groupId, kind: "group", children }] },
        { id: otherId, answeringPolicy, items: [question(300)] },
      ],
      extractionIssues: [],
    }),
  );
  /** Raw marks of every question, with a nested list for each group. */
  type Marks = string | Marks[];
  const marksOf = (node: DraftNode): Marks =>
    node.kind === "question" ? node.rawMarks : node.children.map(marksOf);
  const marks = ({ sections }: BlueprintWorkingDraft) => sections.map((s) => s.items.map(marksOf));
  const newId = vi.spyOn(crypto, "randomUUID");
  onTestFinished(() => newId.mockRestore());
  newId.mockReturnValueOnce(firstId).mockReturnValueOnce(secondId);
  // IDs from the page and stored IDs can differ in letter case.
  const at = (id: string) => [sectionId.toUpperCase(), id.toUpperCase()] as const;

  const split = splitDraftLeafIntoGroup(draft, ...at(partId));
  expect(marks(split)).toEqual([[[["5", ""], "1"]], ["3"]]);
  const moved = moveDraftGroupChild(split, ...at(partId), 0, 1);
  expect(marks(moved)).toEqual([[[["", "5"], "1"]], ["3"]]);
  const reordered = moveDraftGroupChild(moved, ...at(groupId), 1, -1);
  expect(marks(reordered)).toEqual([[["1", ["", "5"]]], ["3"]]);
  const edited = updateDraftLeaf(reordered, ...at(secondId), (x) => ({ ...x, rawMarks: "2" }));
  expect(marks(edited)).toEqual([[["1", ["2", "5"]]], ["3"]]);
  expect(splitDraftLeafIntoGroup(edited, ...at(firstId))).toEqual(edited);
  expect(updateDraftLeaf(edited, otherId, secondId, (x) => ({ ...x, rawMarks: "9" }))).toEqual(
    edited,
  );
  expect(marks(draft)).toEqual([[["5", "1"]], ["3"]]);
});
