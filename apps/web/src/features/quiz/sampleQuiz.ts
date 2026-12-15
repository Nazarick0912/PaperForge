import {
  QuizAssessmentSchema,
  type QuizAssessment,
  type PortableContent,
} from "@paperforge/shared";

function textContent(text: string): PortableContent {
  return {
    blocks: [
      {
        type: "paragraph",
        inlines: [
          {
            type: "text",
            text: text,
          },
        ],
      },
    ],
  };
}

export const sampleQuiz: QuizAssessment = {
  id: "6eef2381-52bd-49cf-9770-22c5966ba001",
  kind: "quiz",
  title: "Introduction to Biology",
  sourceReferences: [],

  questions: [
    {
      id: "6eef2381-52bd-49cf-9770-22c5966ba002",
      kind: "mcq",
      prompt: textContent("What is photosynthesis?"),

      options: [
        {
          id: "6eef2381-52bd-49cf-9770-22c5966ba003",
          content: textContent("The process of breaking down food"),
        },
        {
          id: "6eef2381-52bd-49cf-9770-22c5966ba004",
          content: textContent("The process of using light to make sugars"),
        },
      ],

      correctOptionId: "6eef2381-52bd-49cf-9770-22c5966ba004",
      sourceReferences: [],
      cognitiveLevel: "remember",
      difficulty: "easy",
      marksHundredths: 100,
      explanation: textContent(
        "Plants use light energy to produce sugars from carbon dioxide and water.",
      ),
    },

    {
      id: "6eef2381-52bd-49cf-9770-22c5966ba006",
      kind: "fillInBlank",
      blankSentence: {
        before: [{ type: "text", text: "The green pigment that absorbs light in plants is " }],
        after: [{ type: "text", text: "." }],
      },
      acceptedAnswers: ["chlorophyll"],
      matchingPolicy: {
        caseSensitive: false,
        trimWhitespace: true,
      },
      sourceReferences: [],
      marksHundredths: 100,
      explanation: textContent("Chlorophyll absorbs light energy used in photosynthesis."),
    },

    {
      id: "6eef2381-52bd-49cf-9770-22c5966ba007",
      kind: "shortAnswer",
      prompt: textContent("Why is light needed for photosynthesis?"),
      answer: {
        mode: "modelAnswer",
        modelAnswer: textContent("Light provides the energy plants use to make sugars."),
      },
      sourceReferences: [],
      marksHundredths: 100,
      explanation: textContent(
        "Chlorophyll absorbs light energy that drives the reactions of photosynthesis.",
      ),
    },

    {
      id: "6eef2381-52bd-49cf-9770-22c5966ba008",
      kind: "shortAnswer",
      prompt: textContent("What gas do plants release during photosynthesis?"),
      answer: {
        mode: "exact",
        acceptedAnswers: ["oxygen", "O2"],
        matchingPolicy: {
          caseSensitive: false,
          trimWhitespace: true,
        },
      },
      sourceReferences: [],
      marksHundredths: 100,
      explanation: textContent("Oxygen is released when water is split during photosynthesis."),
    },

    {
      id: "6eef2381-52bd-49cf-9770-22c5966ba005",
      kind: "trueFalse",
      prompt: textContent("Plants use oxygen to make sugars during photosynthesis."),
      correctAnswer: false,
      sourceReferences: [],
      marksHundredths: 100,
      explanation: textContent(
        "Plants use carbon dioxide and water to make sugars during photosynthesis. Oxygen is released.",
      ),
    },
  ],
};

export const validatedSampleQuiz = QuizAssessmentSchema.parse(sampleQuiz);
