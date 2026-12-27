import { describe, expect, it } from "vitest";
import {
  AssessmentSchema,
  SlideDeckSchema,
  type ExamAssessment,
  type QuizAssessment,
  type SlideDeck,
  type PortableContent,
  type SlideContent,
  type TextInlineNode,
} from "@paperforge/shared";
import { contentToRichText, richTextToContent, toCanonical, toDoc, type Canonical } from "./codecs";
import { withFreshIds } from "./factories";
import { outstanding } from "./issues";
import { totalUnits } from "./marks";
import { parseRichText, serialiseRichText } from "./rich-text";

// Load only synthetic test data. Validate through the public shared schemas.
const fixtures = import.meta.glob<Record<string, unknown>>(
  [
    "../../../../../packages/shared/tests/fixtures/exams/assessments.ts",
    "../../../../../packages/shared/tests/fixtures/quizzes/assessments.ts",
    "../../../../../packages/shared/tests/fixtures/slides/decks.ts",
  ],
  { eager: true },
);
const shared = Object.values(fixtures).flatMap((file) =>
  Object.entries(file).flatMap(([name, value]) => {
    if (!value || typeof value !== "object" || !("questions" in value || "sections" in value))
      return [];
    return [
      {
        name,
        value: "kind" in value ? AssessmentSchema.parse(value) : SlideDeckSchema.parse(value),
      },
    ];
  }),
);

const meta = {
  status: "ready" as const,
  courseCode: "CS101",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: null,
};
function law(value: Canonical) {
  const doc = toDoc(value, meta);
  expect(outstanding(doc)).toEqual([]);
  expect(toCanonical(doc, value)).toStrictEqual({ ok: true, value });
  expect(toCanonical(doc)).toStrictEqual({ ok: true, value });
  if (doc.kind !== "slides" && "kind" in value) expect(totalUnits(doc)).toBe(totalUnits(value));
}

function examples(seed: number) {
  let state = seed;
  function next() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state;
  }
  const pick = <T>(options: readonly T[]): T => options[(next() >>> 8) % options.length]!;
  let counter = 0;
  const id = () => "00000000-0000-4000-8000-" + (++counter).toString(16).padStart(12, "0");
  const sourceReferences = [{ documentId: id(), segmentId: id() }];
  const entity = () => ({ id: id(), sourceReferences });
  const text = (): TextInlineNode => ({
    type: "text",
    text: pick([
      "literal $x$",
      "____",
      "é😀",
      "a\nb",
      "- item",
      "1. first",
      "x\\i3:abc\\",
      "  x  ",
    ]),
    ...pick<Pick<TextInlineNode, "marks">>([
      {},
      { marks: ["bold"] },
      { marks: ["italic"] },
      { marks: ["italic", "bold"] },
      { marks: ["bold", "italic"] },
    ]),
  });
  const math = () => ({
    type: "inlineMath" as const,
    latex: pick(["a_b", "x$y", "x\\", "a\nb", "____", "α"]),
  });
  const content = (): SlideContent => ({
    blocks: [
      { type: "paragraph", inlines: [text(), text()] },
      { type: "orderedList", items: [{ inlines: [text()] }, { inlines: [text(), text()] }] },
      { type: "orderedList", items: [{ inlines: [text()] }] },
      { type: "unorderedList", items: [{ inlines: [text()] }] },
    ],
  });
  const rich = (): PortableContent => ({
    blocks: [
      ...content().blocks,
      { type: "codeBlock", text: '\n\t<item value="&">]]> \n\n\t\t$5 `literal` \\c3:abc\n' },
      { type: "blockMath", latex: math().latex },
      { type: "paragraph", inlines: [text(), math(), math(), text()] },
      { type: "unorderedList", items: [{ inlines: [math()] }] },
    ],
  });
  const marksHundredths = 1 + (next() % 5000);
  const question = () => ({
    ...entity(),
    marksHundredths,
    cognitiveLevel: "create" as const,
    difficulty: "hard" as const,
  });
  const leaf = () => ({
    ...question(),
    kind: "question" as const,
    blueprintSlotId: id(),
    prompt: rich(),
  });
  const exam: ExamAssessment = {
    ...entity(),
    kind: "exam",
    title: "Exam",
    blueprintId: id(),
    sections: [
      {
        id: id(),
        title: "Section",
        blueprintSectionId: id(),
        instructions: rich(),
        answeringPolicy: { mode: "choose", requiredCount: 1 },
        items: [
          {
            ...entity(),
            kind: "group",
            prompt: rich(),
            children: [
              {
                ...entity(),
                kind: "group",
                children: [
                  {
                    ...leaf(),
                    marking: {
                      mode: "criteria",
                      criteria: [{ id: id(), description: rich(), marksHundredths }],
                      notes: rich(),
                      modelAnswer: rich(),
                    },
                  },
                ],
              },
            ],
          },
          { ...leaf(), marking: { mode: "descriptive", modelAnswer: rich(), guidance: rich() } },
        ],
      },
      {
        id: id(),
        title: "All",
        answeringPolicy: { mode: "all" },
        items: [
          { ...leaf(), marking: { mode: "descriptive", modelAnswer: rich(), guidance: rich() } },
        ],
      },
    ],
  };
  const exact = {
    acceptedAnswers: ["Yes", " no "],
    matchingPolicy: { caseSensitive: pick([true, false]), trimWhitespace: pick([true, false]) },
  };
  const option = { id: id(), content: rich() };
  const quiz: QuizAssessment = {
    ...entity(),
    kind: "quiz",
    title: "Quiz",
    questions: [
      {
        ...question(),
        kind: "mcq",
        prompt: rich(),
        options: [{ id: id(), content: rich() }, option],
        correctOptionId: option.id.toUpperCase(),
        explanation: rich(),
      },
      {
        ...question(),
        kind: "trueFalse",
        prompt: rich(),
        correctAnswer: pick([true, false]),
        explanation: rich(),
      },
      {
        ...question(),
        kind: "fillInBlank",
        context: rich(),
        blankSentence: { before: [text(), math(), text()], after: [text(), math(), text()] },
        ...exact,
        explanation: rich(),
      },
      {
        ...question(),
        kind: "shortAnswer",
        prompt: rich(),
        answer: { mode: "exact", ...exact },
        explanation: rich(),
      },
      {
        ...question(),
        kind: "shortAnswer",
        prompt: rich(),
        answer: { mode: "modelAnswer", modelAnswer: rich(), guidance: rich() },
        explanation: rich(),
      },
    ],
  };
  const slide = () => ({
    ...entity(),
    outlineSlideId: id(),
    title: "Title",
    subtitle: "$5",
    speakerNotes: "____",
  });
  const deck: SlideDeck = {
    ...entity(),
    title: "Deck",
    theme: pick(["academic-clean", "warm-editorial", "slate-minimal", "deep-navy"] as const),
    aspectRatio: "16:9",
    outlineId: id(),
    sections: [
      {
        ...entity(),
        title: "Section",
        outlineSectionId: id(),
        learningObjectives: ["Understand"],
        slides: [
          { ...slide(), layout: "title" },
          { ...slide(), layout: "sectionDivider" },
          { ...slide(), layout: "titleAndContent", body: content() },
          {
            ...slide(),
            layout: "twoColumn",
            leftColumn: { heading: "Left", content: content() },
            rightColumn: { content: content() },
          },
        ],
      },
    ],
  };
  return { exam, quiz, deck };
}

describe("LAW 1: open and save", () => {
  it.each(shared)("$name", ({ value }) => law(value));
  it.each(Object.entries(examples(123)))("all branches of %s", (_, value) => law(value));
  it("round-trips 102 seeded schema-valid documents", () => {
    const seeds = [...Array.from({ length: 32 }, (_, index) => index * 3), 97, 99];
    for (const seed of seeds) {
      const { exam, quiz, deck } = examples(seed);
      for (const value of [
        AssessmentSchema.parse(exam),
        AssessmentSchema.parse(quiz),
        SlideDeckSchema.parse(deck),
      ]) {
        expect(toCanonical(toDoc(value), value)).toStrictEqual({ ok: true, value });
      }
    }
  });
});

describe("LAW 2: edit one field", () => {
  const titleFixtures = shared.filter(({ name }) =>
    [
      "scenarioKPostHandoffEditedFixture",
      "scenarioHRichMathQuizFixture",
      "scenarioCConformingDeckFixture",
    ].includes(name),
  );
  it.each(titleFixtures)("$name title", ({ value }) => {
    const doc = toDoc(value, meta);
    doc.title = "Updated";
    expect(toCanonical(doc, value)).toStrictEqual({
      ok: true,
      value: { ...value, title: "Updated" },
    });
  });
  it("edits only the nested marking description", () => {
    const { exam } = examples(55),
      doc = toDoc(exam),
      expected = structuredClone(exam);
    function point(value: typeof doc | ExamAssessment) {
      const group = value.sections[0]!.items[0]!;
      if (group.kind !== "group") throw Error();
      const subgroup = group.children[0]!;
      if (subgroup.kind !== "group") throw Error();
      const m = subgroup.children[0]!.marking;
      if (m.mode !== "criteria") throw Error();
      return m.criteria[0]!;
    }
    point(doc).description = "Changed";
    point(expected).description = richTextToContent("Changed");
    expect(toCanonical(doc, exam)).toStrictEqual({ ok: true, value: expected });
  });
  it("keeps marked text and equations on both sides of a newly edited blank", () => {
    const { quiz } = examples(31),
      doc = toDoc(quiz),
      expected = structuredClone(quiz);
    const q = expected.questions[2]!;
    if (q.kind !== "fillInBlank") throw Error();
    doc.questions[2]!.prompt = serialiseRichText([
      { text: "a", display: false },
      { text: "then", italic: true },
      { text: "____" },
      { text: "if", bold: true },
      { text: "b", display: false },
    ]);
    q.blankSentence = {
      before: [
        { type: "inlineMath", latex: "a" },
        { type: "text", text: "then", marks: ["italic"] },
      ],
      after: [
        { type: "text", text: "if", marks: ["bold"] },
        { type: "inlineMath", latex: "b" },
      ],
    };
    expect(toCanonical(doc, quiz)).toStrictEqual({ ok: true, value: expected });
  });
  it("changes one column", () => {
    const { deck } = examples(72),
      doc = toDoc(deck),
      expected = structuredClone(deck);
    const slide = doc.sections[0]!.slides[3]!,
      target = expected.sections[0]!.slides[3]!;
    if (slide.layout !== "twoColumn" || target.layout !== "twoColumn") throw Error();
    slide.rightColumn.content = "- New";
    target.rightColumn.content = {
      blocks: [{ type: "unorderedList", items: [{ inlines: [{ type: "text", text: "New" }] }] }],
    };
    expect(toCanonical(doc, deck)).toStrictEqual({ ok: true, value: expected });
  });
});

it("keeps legacy runs and arbitrary equation delimiters", () => {
  expect(parseRichText("\\t3:$5!\\i2:x$\\d2:y\\$a$$$b$$")).toEqual([
    { text: "$5!" },
    { display: false, text: "x$" },
    { display: true, text: "y\\" },
    { display: false, text: "a" },
    { display: true, text: "b" },
  ]);
  const base: PortableContent = {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "- not a bullet" }] }],
  };
  expect(richTextToContent(contentToRichText(base), base)).toBe(base);
});

it.each(Object.entries(examples(22)))(
  "duplicates %s with fresh owned ids and original citations",
  (_, value) => {
    const doc = toDoc(value);
    const before = structuredClone(doc);
    const copy = withFreshIds(doc);
    expect(doc).toStrictEqual(before);
    const ids = (x: unknown) =>
      Array.from(JSON.stringify(x).matchAll(/"id":"([^"]+)"/g), (m) => m[1]);
    expect(ids(copy)).toHaveLength(ids(doc).length);
    expect(ids(copy).some((id) => ids(doc).includes(id))).toBe(false);
    expect(JSON.stringify(copy)).not.toMatch(/"(?:blueprint|outline)\w*Id"/);
    expect(copy.sourceReferences).toEqual(doc.sourceReferences);
    expect(toCanonical(copy).ok).toBe(true);
    if (copy.kind === "quiz") {
      const mcq = copy.questions[0]!;
      if (mcq.kind !== "mcq") throw Error();
      expect(mcq.correctOptionId).toBe(mcq.options[1]!.id);
    }
  },
);
