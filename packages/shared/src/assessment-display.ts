import type { Assessment } from "./schemas/assessment-union.js";
import { calculateExamAssessmentMarks } from "./schemas/exam/index.js";
import { calculateQuizAssessmentMarks } from "./schemas/quiz/index.js";

export function assessmentMarks(a: Assessment) {
  return a.kind === "exam"
    ? calculateExamAssessmentMarks(a).requiredMarksHundredths
    : calculateQuizAssessmentMarks(a).totalMarksHundredths;
}

export function letters(i: number): string {
  return (i >= 26 ? letters(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
}
function roman(n: number) {
  let result = "";
  for (const [value, symbol] of [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ] as const) {
    while (n >= value) {
      result += symbol;
      n -= value;
    }
  }
  return result;
}
export function questionLabel(index: number, depth = 0) {
  return depth === 0
    ? String(index + 1)
    : "(" + (depth === 1 ? letters(index).toLowerCase() : roman(index + 1)) + ")";
}
