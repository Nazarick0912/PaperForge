// @vitest-environment node

import { expect, it } from "vitest";
import { seedDocs, seedSources } from "../data";
import {
  questionLabel,
  refusal,
  slideUnavailable,
  request,
  slideRequest,
  unavailable,
} from "./instructions";

it.each([
  ["make it harder", "harder"],
  ["harder", "harder"],
  ["make this question more challenging", "harder"],
  ["a bit tougher", "harder"],
  ["can you make this more difficult?", "harder"],
  ["make this easier", "easier"],
  ["simplify", "easier"],
  ["less difficult", "easier"],
  ["please rephrase the question", "reworded"],
  ["reword this", "reworded"],
  ["make it clearer", "reworded"],
  ["rewrite this question", "reworded"],
  ["reword more clearly", "reworded"],
  ["shorter", "shorter"],
  ["shorten this", "shorter"],
  ["use fewer words", "shorter"],
  ["make this more concise", "shorter"],
  ["less wordy", "shorter"],
  ["different", "different"],
  ["give me another question", "different"],
  ["a new question", "different"],
  ["show working", "working"],
  ["ask students to show their working", "working"],
  ["show all steps", "working"],
  ["worth 8 marks", "marks"],
  ["make this worth 1 mark", "marks"],
  ["set it to 12 marks", "marks"],
  ["add a part", "add"],
  ["include another part", "add"],
  ["add a part on trees", "add"],
  ["about trees", "topic"],
  ["a question covering osmosis", "topic"],
  ["rewrite this on matrices", "topic"],
  ["make it funnier", "unknown"],
  ["translate to Malay", "unknown"],
  ["worth 0 marks", "unknown"],
  ["don't make it harder", "unknown"],
  ["change the font", "unknown"],
  ["write a song", "unknown"],
])("reads question request %s", (hint, expected) => {
  const action = request("reworded", hint!);
  expect(action.intent).toBe(expected);
  if (expected === "unknown")
    expect(unavailable(action)).toContain("That change isn't available for this question.");
});
it.each([
  ["shorten", "shortened"],
  ["fewer words", "shortened"],
  ["make it shorter", "shortened"],
  ["simplify this slide", "simplified"],
  ["simplify the language", "simplified"],
  ["use plain English", "simplified"],
  ["add an example", "withExample"],
  ["give a practical example", "withExample"],
  ["add a question for students", "discussion"],
  ["a discussion question", "discussion"],
  ["add a discussion question about the cost of the link between A and B", "discussion"],
  ["add a diagram", "diagram"],
  ["turn this slide into a diagram", "diagram"],
  ["include a figure", "diagram"],
  ["retitle this slide to Supply", "retitle"],
  ["change the title to New ideas", "retitle"],
  ["rewrite this slide about medieval pottery", "unknown"],
  ["make it funnier", "unknown"],
  ["translate to Malay", "unknown"],
  ["retitle", "unknown"],
  ["add a diagram of a dragon", "unknown"],
])("reads slide request %s", (hint, expected) =>
  expect(slideRequest("simplified", hint!).intent).toBe(expected),
);
it("keeps compound requests and courtesies out of slide titles", () => {
  expect(slideRequest("shortened", "retitle to Costs and shorten it")).toMatchObject({
    intent: "unknown",
    multiple: expect.stringContaining("one change at a time"),
  });
  expect(slideRequest("shortened", "rename to Costs and benefits, please")).toEqual({
    intent: "retitle",
    title: "Costs and benefits",
  });
  expect(slideRequest("shortened", "shorten and add a diagram").multiple).toContain(
    "one change at a time",
  );
  expect(unavailable(request("different", "make it harder and translate to French"))).toContain(
    "Only “make it harder” was understood",
  );
  expect(request("different", "focus on the").intent).toBe("unknown");
});
it("uses topic-specific refusals only for named topics", () => {
  expect(unavailable(request("different", "write a question about medieval pottery"))).toContain(
    "No question on medieval pottery in these sources",
  );
  expect(request("different", "make it worth 8 marks").marks).toBe(8);
});

it.each([
  ["demand", "focus on price elasticity", 3],
  ["demand", "make it about elasticity of prices", 3],
  ["demand", "change it to PED", 3],
  ["transport", "something on sodium potassium pumps", 5],
  ["transport", "focus on Na+/K+ pump", 5],
] as const)("links to used %s questions for %s", (id, hint, number) => {
  const quiz = seedDocs.filter((d) => d.kind === "quiz").find((d) => d.id === id)!;
  const action = request("reworded", hint);
  expect(action.intent).toBe("topic");
  expect(refusal(action, hint, false, quiz.questions, seedSources, "quiz")).toMatchObject({
    message: "This quiz already uses the questions on " + action.topic,
    links: expect.arrayContaining([{ number, id: "quiz-" + quiz.questions[number - 1]!.id }]),
  });
});
it("offers only related changes and warns before replacing corrections", () => {
  expect(unavailable(request("different", "use different numbers"))).toContain(
    "Different question",
  );
  expect(
    unavailable(request("different", "make it true or false"), "make it true or false", true),
  ).toContain("question type menu");
  expect(slideUnavailable("unknown", "make the title a question")).toContain("Rename to ...");
  for (const mode of ["different", "harder", "easier"] as const)
    expect(questionLabel(request(mode, ""), true)).toContain("Your edits aren't included");
  expect(questionLabel(request("different", "show working"), true)).not.toContain("edits");
});

it.each([
  ["use a real world example", "Add an example", "Add an example"],
  ["translate to Malay", "Reword more clearly", "Simplify the language"],
])("suggests recognised alternatives for %s", (hint, question, slide) => {
  const change = request("reworded", hint);
  const slideChange = slideRequest("simplified", hint);
  expect(change.intent).toBe("unknown");
  expect(slideChange.intent).toBe("unknown");
  expect(unavailable(change, hint)).toContain(question);
  expect(slideUnavailable(slideChange.intent, hint)).toContain(slide);
  expect(request("reworded", question).intent).not.toBe("unknown");
  expect(slideRequest("simplified", slide).intent).not.toBe("unknown");
});
