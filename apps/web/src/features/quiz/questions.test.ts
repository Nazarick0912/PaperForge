import { describe, expect, it } from "vitest";
import { contentToRichText, newQuizQuestion, starterText } from "../../lib/workspace";
import { asType } from "./questions";

describe("asType", () => {
  const question = { ...newQuizQuestion("trueFalse"), prompt: starterText.prompt };

  it("uses the fill-in-the-blank default for an untouched starter prompt", () => {
    expect(asType(question, "fillInBlank").prompt).toBe(newQuizQuestion("fillInBlank").prompt);
  });

  it("moves block code to the context when switching to an inline blank", () => {
    const prompt = contentToRichText({ blocks: [{ type: "codeBlock", text: "\n\treturn 1;\n" }] });
    expect(asType({ ...question, prompt }, "fillInBlank")).toMatchObject({
      context: prompt,
      prompt: newQuizQuestion("fillInBlank").prompt,
    });
  });

  it("carries an authored prompt into fill-in-the-blank unchanged", () => {
    const prompt = "  The capital of Japan is ____.";
    expect(asType({ ...question, prompt }, "fillInBlank").prompt).toBe(prompt);
  });

  it("keeps the starter prompt for mcq", () => {
    expect(asType(question, "mcq").prompt).toBe(starterText.prompt);
  });

  it("keeps the starter prompt for trueFalse", () => {
    expect(asType({ ...question, correctAnswer: false }, "trueFalse")).toMatchObject({
      kind: "trueFalse",
      correctAnswer: false,
      prompt: starterText.prompt,
    });
  });
});
