import { randomUUID } from "node:crypto";
import type {
  ExamAssessment,
  ExamLeafQuestion,
  QuizAssessment,
  PortableContent,
} from "@paperforge/shared";

const identity = () => ({ id: randomUUID(), sourceReferences: [] });
const paragraph = (text: string): PortableContent => ({
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
});
const math = (latex: string): PortableContent => ({ blocks: [{ type: "blockMath", latex }] });
function leaf(prompt: string, answer: string, guidance: string): ExamLeafQuestion {
  return {
    ...identity(),
    kind: "question",
    marksHundredths: 200,
    prompt: paragraph(prompt),
    cognitiveLevel: "apply",
    difficulty: "medium",
    marking: { mode: "descriptive", modelAnswer: math(answer), guidance: paragraph(guidance) },
  };
}

export function sampleExam(): ExamAssessment {
  const slope = leaf(
    "Find the gradient at x = 2.",
    "f'(2)=4",
    "Award one mark for substitution and one for the value.",
  );
  return {
    ...identity(),
    kind: "exam",
    title: "Calculus I · Midterm examination",
    sections: [
      {
        id: randomUUID(),
        title: "Differentiation",
        answeringPolicy: { mode: "all" },
        instructions: paragraph("Show each step and give exact answers."),
        items: [
          {
            ...identity(),
            kind: "group",
            prompt: {
              blocks: [...paragraph("Consider the function").blocks, ...math("f(x)=x^2+3").blocks],
            },
            children: [
              leaf(
                "Differentiate the function.",
                "f'(x)=2x",
                "Apply the power rule and drop the constant.",
              ),
              {
                ...identity(),
                kind: "group",
                prompt: paragraph("At the point where x = 2"),
                children: [
                  slope,
                  {
                    ...leaf("Write the tangent equation.", "y=4x-1", ""),
                    marking: {
                      mode: "criteria",
                      modelAnswer: math("y-7=4(x-2)"),
                      criteria: [
                        "Use the point (2, 7).",
                        "Use the correct gradient in the line equation.",
                      ].map((text) => ({
                        id: randomUUID(),
                        description: paragraph(text),
                        marksHundredths: 100,
                      })),
                    },
                  },
                ],
              },
            ],
          },
          leaf(
            "Find the second derivative of the same function.",
            "f''(x)=2",
            "Accept an equivalent constant expression.",
          ),
        ],
      },
      {
        id: randomUUID(),
        title: "Integration",
        answeringPolicy: { mode: "choose", requiredCount: 1 },
        items: [
          leaf("Integrate 2x with respect to x.", "x^2+C", "Include the integration constant."),
          leaf(
            "Integrate cos x with respect to x.",
            "\\sin x+C",
            "Include the integration constant.",
          ),
        ],
      },
    ],
  };
}
export function sampleQuiz(): QuizAssessment {
  const common = () => ({
    ...identity(),
    marksHundredths: 100,
    cognitiveLevel: "remember" as const,
    difficulty: "easy" as const,
  });
  const correct = randomUUID();
  return {
    ...identity(),
    kind: "quiz",
    title: "Algebra · Quick check",
    questions: [
      {
        ...common(),
        kind: "mcq",
        prompt: {
          blocks: [
            {
              type: "paragraph",
              inlines: [
                { type: "text", text: "Solve " },
                { type: "inlineMath", latex: "2x+1=9" },
              ],
            },
          ],
        },
        correctOptionId: correct,
        options: [
          { id: correct, content: paragraph("4") },
          { id: randomUUID(), content: paragraph("5") },
          { id: randomUUID(), content: paragraph("8") },
        ],
        explanation: math("x=(9-1)/2=4"),
      },
      {
        ...common(),
        kind: "trueFalse",
        prompt: paragraph("Every square of a real number is positive."),
        correctAnswer: false,
        explanation: paragraph("Zero squared is zero."),
      },
      {
        ...common(),
        kind: "fillInBlank",
        blankSentence: {
          before: [{ type: "text", text: "The additive identity is " }],
          after: [{ type: "text", text: "." }],
        },
        acceptedAnswers: ["zero", "0"],
        matchingPolicy: { trimWhitespace: true, caseSensitive: false },
        explanation: math("x+0=x"),
      },
      {
        ...common(),
        kind: "shortAnswer",
        prompt: paragraph(
          "Which capital letter denotes the set of real numbers in standard blackboard notation?",
        ),
        answer: {
          mode: "exact",
          acceptedAnswers: ["R"],
          matchingPolicy: { trimWhitespace: true, caseSensitive: true },
        },
        explanation: math("\\mathbb{R}"),
      },
    ],
  };
}
