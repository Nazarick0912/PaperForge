import {
  MARK_UNITS_PER_MARK,
  type PortableContent,
  type QuizMcqQuestion,
  type QuizQuestion,
} from "@paperforge/shared";

function textContent(text: string): PortableContent {
  return {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
  };
}

function templateId(number: number) {
  return `6eef2381-52bd-49cf-9770-22c5966bb${String(number).padStart(3, "0")}`;
}

function questionFields(number: number, explanation: string) {
  return {
    id: templateId(number),
    sourceReferences: [],
    marksHundredths: MARK_UNITS_PER_MARK,
    explanation: textContent(explanation),
  };
}

function multipleChoice(
  number: number,
  prompt: string,
  choices: readonly string[],
  correctIndex: number,
  explanation: string,
): QuizMcqQuestion {
  return {
    ...questionFields(number, explanation),
    kind: "mcq",
    prompt: textContent(prompt),
    options: choices.map((choice, index) => ({
      id: templateId(number * 10 + index),
      content: textContent(choice),
    })),
    correctOptionId: templateId(number * 10 + correctIndex),
  };
}

export const MOCK_QUIZ_QUESTION_BANK: readonly QuizQuestion[] = [
  multipleChoice(
    1,
    "Which organelle carries out photosynthesis in plant cells?",
    ["Nucleus", "Chloroplast", "Ribosome"],
    1,
    "Chloroplasts contain the structures and pigments that carry out photosynthesis.",
  ),
  multipleChoice(
    2,
    "Which gas supplies the carbon that plants use to build sugars?",
    ["Oxygen", "Nitrogen", "Carbon dioxide"],
    2,
    "Carbon dioxide supplies the carbon atoms used to build sugars during photosynthesis.",
  ),
  multipleChoice(
    3,
    "Which part of a typical plant absorbs most of its water from the soil?",
    ["Roots", "Flowers", "Leaves"],
    0,
    "Roots absorb water from the soil and transport it to the rest of the plant.",
  ),
  {
    ...questionFields(
      4,
      "Plant cells use cellular respiration to release usable energy from sugars.",
    ),
    kind: "trueFalse",
    prompt: textContent("Plant cells carry out cellular respiration."),
    correctAnswer: true,
  },
  {
    ...questionFields(5, "Photosynthesis requires an energy input from light."),
    kind: "trueFalse",
    prompt: textContent("Photosynthesis can continue indefinitely in complete darkness."),
    correctAnswer: false,
  },
  {
    ...questionFields(
      6,
      "Stomata are small openings that allow gases to move into and out of a leaf.",
    ),
    kind: "fillInBlank",
    blankSentence: {
      before: [{ type: "text", text: "The small openings for gas exchange in leaves are called " }],
      after: [{ type: "text", text: "." }],
    },
    acceptedAnswers: ["stomata"],
    matchingPolicy: { caseSensitive: false, trimWhitespace: true },
  },
  {
    ...questionFields(
      7,
      "Iodine changes to blue-black in the presence of starch, making stored starch visible.",
    ),
    kind: "shortAnswer",
    prompt: textContent("How can iodine solution help you tell whether a leaf contains starch?"),
    answer: {
      mode: "modelAnswer",
      modelAnswer: textContent(
        "Add iodine solution to the prepared leaf. A blue-black color indicates that starch is present.",
      ),
    },
  },
  {
    ...questionFields(
      8,
      "Xylem carries water and dissolved minerals from the roots toward the leaves.",
    ),
    kind: "shortAnswer",
    prompt: textContent("Name the plant tissue that carries water from roots toward leaves."),
    answer: {
      mode: "exact",
      acceptedAnswers: ["xylem", "xylem tissue"],
      matchingPolicy: { caseSensitive: false, trimWhitespace: true },
    },
  },
];
