// @vitest-environment node

import { expect, it } from "vitest";
import { seedDocs } from "../data";
import { currentDoc, currentDocs, outstanding } from "./index";

it("derives Draft for incomplete working copies without changing the saved status", () => {
  const doc = seedDocs.find((d) => d.kind === "exam" && d.status === "ready");
  if (doc?.kind !== "exam") throw Error("Expected a ready exam");
  const copy = structuredClone(doc);
  expect(outstanding(copy)).toEqual([]);
  copy.targetMarks += 7;
  const q = copy.sections.flatMap((s) => s.questions).find((q) => q.parts.length)!;
  q.stem = " ";
  q.parts[0]!.stem = "";
  q.parts[0]!.marking = [];
  const workspace = { docs: [doc], sources: [], workingCopies: { [doc.id]: copy } };
  expect(outstanding(copy).map((i) => i.field)).toEqual(["stem", "part-0", "marking-0-0", "marks"]);
  expect(currentDoc(workspace, doc.id)?.status).toBe("draft");
  expect(currentDocs(workspace)[0]?.status).toBe("draft");
  expect(doc.status).toBe("ready");
  expect(copy.status).toBe("ready");
});

it("links every missing quiz answer, prompt and explanation to the question", () => {
  const doc = structuredClone(seedDocs.find((d) => d.kind === "quiz" && d.status === "ready"));
  if (doc?.kind !== "quiz") throw Error("Expected a ready quiz");
  const mcq = doc.questions.find((q) => q.type === "mcq")!;
  mcq.prompt = "";
  mcq.correctChoiceId = "";
  mcq.explanation = " ";
  const blank = doc.questions.find((q) => q.type === "fillBlank")!;
  blank.answers = [" "];
  const short = doc.questions.find((q) => q.type === "shortAnswer")!;
  short.modelAnswer = "";
  expect(outstanding(doc).map((i) => [i.itemId, i.field])).toEqual(
    expect.arrayContaining([
      [mcq.id, "prompt"],
      [mcq.id, "correct"],
      [mcq.id, "explanation"],
      [blank.id, "accepted"],
      [short.id, "model"],
    ]),
  );
});

it("accepts a cover without subtitle and detects untitled or blank content slides", () => {
  const deck = structuredClone(seedDocs.find((d) => d.kind === "slides"));
  if (deck?.kind !== "slides") throw Error("Expected a deck");
  const base = { notes: "Presenter only", title: "Test" };
  deck.slides = [
    { ...base, id: "a", layout: "title", subtitle: "" },
    { ...base, id: "b", layout: "callout", statement: "", support: " " },
    { ...base, id: "c", layout: "bullets", title: "", bullets: ["x"] },
  ];
  expect(outstanding(deck).map((i) => [i.itemId, i.field])).toEqual([
    ["b", "body"],
    ["c", "title"],
  ]);
});

it("keeps unnamed exams and quizzes out of ready documents", () => {
  for (const doc of seedDocs.filter((d) => d.kind !== "slides")) {
    const unnamed = { ...doc, title: "  ", status: "ready" as const };
    expect(outstanding(unnamed)[0]?.field).toBe("documentTitle");
    expect(currentDocs({ docs: [unnamed], sources: [], workingCopies: {} })[0]?.status).toBe(
      "draft",
    );
  }
});
it("asks for the deck name even if the slide titles are complete", () => {
  const deck = seedDocs.find((doc) => doc.kind === "slides")!;
  expect(outstanding({ ...deck, title: " " })).toEqual([
    { text: "The slide deck needs a title", field: "deckTitle" },
  ]);
});
