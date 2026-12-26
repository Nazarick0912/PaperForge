import { newExamProfile } from "@paperforge/shared";
import { expect, it } from "vitest";
import { contentToRichText, toCanonical, toDoc } from "./codecs";
import {
  newExam,
  newGroup,
  newLeaf,
  newQuiz,
  newQuizQuestion,
  newDeck,
  newSlide,
  newSlideSection,
  starterText,
} from "./factories";
import { outstanding } from "./issues";
import { paperMarks, quizMarks } from "./marks";
import { tree, walk } from "../../features/exam/tree";
import type { Doc, ExamGroup } from "./types";

function fails(doc: Doc, ...fields: string[]) {
  const issues = outstanding(doc);
  expect(issues.map((i) => i.field)).toEqual(expect.arrayContaining(fields));
  expect(toCanonical(doc)).toStrictEqual({ ok: false, issues });
  for (const issue of issues) {
    expect(issue.text).not.toMatch(/invalid input|expected|schema|uuid|hundredths|zod|too_small/i);
    expect(issue.text).toMatch(/[^.]\.$/);
    expect(issue.field).toBeTruthy();
  }
  return issues;
}

it("points to empty and oversized code without treating internal blank lines as issues", () => {
  const doc = newExam("HTML");
  const leaf = newLeaf();
  doc.sections[0]!.items = [leaf];
  const check = (text: string) => {
    leaf.prompt = contentToRichText({ blocks: [{ type: "codeBlock", text }] });
    return outstanding(doc).find((issue) => issue.field === "stem");
  };
  expect(check("  \t\n")?.text).toContain("empty code block");
  expect(check("x".repeat(8193))?.text).toContain("8,192");
  expect(check("\n\t<b>\n\n</b>\n")).toBeUndefined();
});

it("points to incomplete exam fields including optional text that was left empty", () => {
  const doc = newExam(" ");
  const section = doc.sections[0]!;
  section.title = "";
  section.instructions = " ";
  const leaf = newLeaf();
  leaf.marksHundredths = "";
  section.items = [leaf];
  fails(doc, "documentTitle", "title", "instructions", "stem", "score", "model", "guidance");
  leaf.marking = { mode: "criteria", modelAnswer: "answer", notes: " ", criteria: [] };
  fails(doc, "marking-0", "notes");
  leaf.marking.criteria.push({ id: crypto.randomUUID(), description: "", marksHundredths: 0 });
  fails(doc, "marking-0");
  const group = newGroup();
  group.children = [];
  section.items = [group];
  expect(fails(doc, "add")).toContainEqual(
    expect.objectContaining({ itemId: group.id, field: "add" }),
  );
  section.items = [];
  fails(doc, "add");
  doc.sections = [];
  fails(doc, "add");
});

it("shows the shortfall on the right marking point", () => {
  const doc = newExam(),
    leaf = newLeaf();
  doc.sections[0]!.items = [leaf];
  leaf.prompt = "Explain";
  leaf.marksHundredths = 800;
  leaf.marking = {
    mode: "criteria",
    modelAnswer: "A",
    criteria: [{ id: crypto.randomUUID(), description: "Point", marksHundredths: 600 }],
  };
  expect(fails(doc, "marking-0")).toEqual([
    {
      field: "marking-0",
      itemId: leaf.id,
      text: "Question 1 has 6 of 8 marks in the marking scheme.",
    },
  ]);
});

it("reports both choose constraints and counts required marks across nested groups", () => {
  const doc = newExam(),
    section = doc.sections[0]!;
  const group: ExamGroup = newGroup(),
    subgroup = newGroup(),
    leaf = newLeaf();
  group.children = [subgroup];
  section.items = [group, leaf];
  section.answeringPolicy = { mode: "choose", requiredCount: 2 };
  leaf.marksHundredths = 125;
  const messages = fails(doc, "answeringPolicy")
    .map((i) => i.text)
    .join(" ");
  expect(messages).toMatch(/at least one/);
  expect(messages).toMatch(/same total marks/);
  section.answeringPolicy.requiredCount = 0;
  fails(doc, "answeringPolicy");
  section.answeringPolicy.requiredCount = 1;
  subgroup.children[0]!.marksHundredths = 125;
  expect(outstanding(doc).some((i) => i.field === "answeringPolicy")).toBe(false);
  expect(paperMarks(doc)).toBe(1.25);
  expect(walk(tree(group, 2)).map((b) => b.label)).toEqual(["2", "(a)", "(i)"]);
  section.answeringPolicy = { mode: "all" };
  expect(paperMarks(doc)).toBe(2.5);
});

it.each(["No blank", "____", "Two ____ and ____", "____ $$x$$", "________"])(
  "rejects the blank prompt %s",
  (prompt) => {
    const doc = newQuiz(),
      q = newQuizQuestion("fillInBlank");
    q.prompt = prompt;
    q.explanation = "Because";
    q.acceptedAnswers = ["x"];
    doc.questions = [q];
    expect(fails(doc, "prompt")).toHaveLength(1);
  },
);

it("checks accepted answers using the lecturer's matching rules", () => {
  const doc = newQuiz(),
    q = newQuizQuestion("fillInBlank");
  q.prompt = "A ____";
  q.explanation = "Because";
  doc.questions = [q];
  q.context = "";
  q.acceptedAnswers = [];
  fails(doc, "context", "accepted");
  delete q.context;
  q.acceptedAnswers = ["Exact", " exact "];
  fails(doc, "accepted");
  q.matchingPolicy.trimWhitespace = false;
  expect(toCanonical(doc).ok).toBe(true);
  q.matchingPolicy = { caseSensitive: true, trimWhitespace: true };
  expect(toCanonical(doc).ok).toBe(true);
});

it("checks the choices, correct answer, marks, model and explanation", () => {
  const doc = newQuiz("");
  const q = newQuizQuestion("mcq"),
    s = newQuizQuestion("shortAnswer");
  doc.questions = [q, s];
  q.options.pop();
  q.marksHundredths = 1.5;
  fails(doc, "documentTitle", "prompt", "choices", "correct", "score", "explanation", "accepted");
  q.marksHundredths = 100;
  expect(quizMarks(doc)).toBe(2);
  s.answer = { mode: "modelAnswer", modelAnswer: "", guidance: " " };
  fails(doc, "model", "guidance");
  doc.questions = [];
  fails(doc, "add");
});

it("validates each column, objectives and notes, and rejects maths on slides", () => {
  const doc = newDeck("");
  const section = newSlideSection(" ");
  doc.sections = [section];
  section.learningObjectives = [" "];
  const body = newSlide("titleAndContent"),
    columns = newSlide("twoColumn");
  body.body = "$x$";
  columns.subtitle = " ";
  columns.speakerNotes = "";
  columns.leftColumn.heading = " ";
  columns.rightColumn.heading = "";
  section.slides = [body, columns];
  fails(
    doc,
    "deckTitle",
    "title",
    "learningObjectives",
    "subtitle",
    "speakerNotes",
    "body",
    "leftHeading",
    "rightHeading",
    "leftColumn",
    "rightColumn",
  );
  section.slides = [];
  fails(doc, "add");
  doc.sections = [];
  fails(doc, "add");
});

it("lets a visual stand in for a slide's text, but never drops text it can't save", () => {
  const doc = newDeck("Lanterns");
  const section = newSlideSection("Counts");
  const slide = newSlide("titleAndContent");
  slide.title = "Lanterns by metal";
  section.slides = [slide];
  doc.sections = [section];
  const visual = { kind: "table" as const, header: ["Metal", "Lanterns"], rows: [["Tin", "12"]] };

  for (const body of ["", " ", "\n", "- "]) {
    slide.body = body;
    delete slide.visual;
    expect(fails(doc, "body")).toHaveLength(1);
    slide.visual = visual;
    const saved = toCanonical(doc);
    expect(saved).toMatchObject({
      ok: true,
      value: { sections: [{ slides: [{ body: { blocks: [] }, visual }] }] },
    });
    if (!saved.ok || !("sections" in saved.value)) throw Error();
    expect(toDoc(saved.value)).toMatchObject({ sections: [{ slides: [{ body: "", visual }] }] });
  }
  slide.body = "$x$";
  fails(doc, "body");
  slide.body = "Tin leads.";
  expect(toCanonical(doc)).toMatchObject({ ok: true });
});

it("keeps draft saved content separate from a pending rewrite", () => {
  const doc = newDeck(),
    slide = doc.sections[0]!.slides[0]!;
  expect(outstanding(doc, { [doc.id]: { [slide.id]: { pending: true } } })).toEqual([
    { itemId: slide.id, field: "rewrite", text: "Slide 1 has a rewrite waiting." },
  ]);
  expect(toCanonical(doc).ok).toBe(true);
});
it("returns a plain fallback for an unexpected identity collision", () => {
  const doc = newDeck();
  doc.sections[0]!.id = doc.id;
  const saved = toCanonical(doc);
  expect(saved).toEqual({
    ok: false,
    issues: [{ field: "add", text: expect.stringMatching(/repeated items/) }],
  });
});

it.each(["Text\n\nMore", "Text\n", "Text $$x$$", "- $$x$$", "- "])(
  "rejects unrepresentable rows in %s without dropping text",
  (prompt) => {
    const doc = newQuiz(),
      q = newQuizQuestion("trueFalse");
    q.explanation = "Reason";
    q.prompt = prompt;
    doc.questions = [q];
    expect(fails(doc, "prompt")).toHaveLength(1);
    expect(q.prompt).toBe(prompt);
  },
);

it("allows saving starter text but only flags whole starter sentences", () => {
  const doc = newQuiz();
  const q = newQuizQuestion("trueFalse");
  doc.questions = [q];
  q.prompt = "  Write your first question here.  ";
  q.explanation = "Discuss the tip: Explain the answer here.";
  expect(toCanonical(doc).ok).toBe(true);
  expect(outstanding(doc).map((issue) => issue.text)).toEqual([
    "Question 1 still has starter text in the prompt.",
  ]);
});

it("reports starter sentences only in their own fields", () => {
  const doc = newQuiz();
  const choice = newQuizQuestion("mcq");
  choice.prompt = starterText.explanation;
  choice.options[0]!.content = starterText.prompt;
  choice.options[1]!.content = starterText.explanation;
  choice.correctOptionId = choice.options[0]!.id;
  choice.explanation = starterText.prompt;
  const model = newQuizQuestion("shortAnswer");
  model.prompt = starterText.prompt;
  model.answer = {
    mode: "modelAnswer",
    modelAnswer: starterText.guidance,
    guidance: starterText.modelAnswer,
  };
  model.explanation = starterText.explanation;
  doc.questions = [choice, model];
  expect(outstanding(doc).map(({ field }) => field)).toEqual(["prompt", "explanation"]);
  model.answer.modelAnswer = starterText.modelAnswer;
  model.answer.guidance = starterText.guidance;
  expect(outstanding(doc).map(({ field }) => field)).toEqual([
    "prompt",
    "model",
    "guidance",
    "explanation",
  ]);
});

it("names questions by their printed number and still totals the right marks", () => {
  const doc = newExam();
  const section = doc.sections[0]!;
  const later = { ...newExam().sections[0]!, items: [newLeaf(), newLeaf()] };
  later.items[1] = { ...newLeaf(), marksHundredths: "" };
  section.items = [newLeaf(), newLeaf(), newLeaf()];
  doc.sections.push(later);
  const last = () => outstanding(doc).find((issue) => issue.field === "score")?.text;
  expect(last()).toMatch(/^Section B, Question 2 needs/);
  doc.presentationProfile = newExamProfile();
  expect(last()).toMatch(/^Section B, Question 5 needs/);
  expect(outstanding(doc).filter((issue) => issue.field === "score")).toHaveLength(1);
});
