import type {
  PortableContent,
  QuizAssessment,
  QuizFillInBlankQuestion,
  QuizMcqQuestion,
  QuizShortAnswerQuestion,
  QuizTrueFalseQuestion,
} from "../../../src/index.js";
import {
  blockMathContentFixture,
  formattedTextContentFixture,
  inlineMathContentFixture,
  malformedLatexContentFixture,
} from "../assessments/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { QUIZ_FIXTURE_IDS } from "./ids.js";

function textContent(text: string): PortableContent {
  return {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
  };
}

/**
 * Scenario A (Synthetic) — MCQ-only quiz: 4 MCQs x 4 options x 100 units = 400 units (4 marks).
 */
export const scenarioAQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioA.quizId,
  kind: "quiz",
  title: "Synthetic MCQ-Only Data Structures Quiz",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioA.q1Id,
      kind: "mcq",
      prompt: textContent("Which data structure is used by breadth-first search (BFS)?"),
      options: [
        { id: QUIZ_FIXTURE_IDS.scenarioA.q1Opt1Id, content: textContent("Stack") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q1Opt2Id, content: textContent("Queue") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q1Opt3Id, content: textContent("Binary heap") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q1Opt4Id, content: textContent("Trie") },
      ],
      correctOptionId: QUIZ_FIXTURE_IDS.scenarioA.q1Opt2Id,
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: FIXTURE_IDS.readablePdf.segment1Id,
        },
      ],
      cognitiveLevel: "remember",
      difficulty: "easy",
      marksHundredths: 100,
      explanation: textContent("BFS visits vertices level by level using a FIFO queue."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioA.q2Id,
      kind: "mcq",
      prompt: textContent(
        "What is the worst-case time complexity of binary search on a sorted array?",
      ),
      options: [
        { id: QUIZ_FIXTURE_IDS.scenarioA.q2Opt1Id, content: textContent("O(1)") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q2Opt2Id, content: textContent("O(log n)") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q2Opt3Id, content: textContent("O(n)") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q2Opt4Id, content: textContent("O(n log n)") },
      ],
      correctOptionId: QUIZ_FIXTURE_IDS.scenarioA.q2Opt2Id,
      sourceReferences: [],
      cognitiveLevel: "understand",
      difficulty: "easy",
      marksHundredths: 100,
      explanation: textContent("Each comparison halves the remaining search interval."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioA.q3Id,
      kind: "mcq",
      prompt: textContent(
        "Which sorting algorithm is stable in its standard linked/array implementation?",
      ),
      options: [
        { id: QUIZ_FIXTURE_IDS.scenarioA.q3Opt1Id, content: textContent("Merge sort") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q3Opt2Id, content: textContent("Heapsort") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q3Opt3Id, content: textContent("Selection sort") },
        {
          id: QUIZ_FIXTURE_IDS.scenarioA.q3Opt4Id,
          content: textContent("In-place Lomuto quicksort"),
        },
      ],
      correctOptionId: QUIZ_FIXTURE_IDS.scenarioA.q3Opt1Id,
      sourceReferences: [],
      cognitiveLevel: "understand",
      difficulty: "medium",
      marksHundredths: 100,
      explanation: textContent("Standard merge sort preserves relative order of equal keys."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioA.q4Id,
      kind: "mcq",
      prompt: textContent(
        "Which condition must hold for topological sorting to exist on a directed graph?",
      ),
      options: [
        { id: QUIZ_FIXTURE_IDS.scenarioA.q4Opt1Id, content: textContent("Graph is complete") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q4Opt2Id, content: textContent("Graph is weighted") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q4Opt3Id, content: textContent("Graph is acyclic") },
        { id: QUIZ_FIXTURE_IDS.scenarioA.q4Opt4Id, content: textContent("Graph is bipartite") },
      ],
      correctOptionId: QUIZ_FIXTURE_IDS.scenarioA.q4Opt3Id,
      sourceReferences: [],
      cognitiveLevel: "remember",
      difficulty: "easy",
      marksHundredths: 100,
      explanation: textContent("Any directed cycle prevents a valid linear dependency ordering."),
    },
  ],
};

/**
 * Scenario B (Synthetic) — MCQ option reordering from Scenario A with unchanged correctOptionId.
 */
export const scenarioBReorderedMcqQuizFixture: QuizAssessment = {
  ...scenarioAQuizFixture,
  questions: [
    {
      ...(scenarioAQuizFixture.questions[0] as QuizMcqQuestion),
      options: [
        (scenarioAQuizFixture.questions[0] as QuizMcqQuestion).options[2]!,
        (scenarioAQuizFixture.questions[0] as QuizMcqQuestion).options[0]!,
        (scenarioAQuizFixture.questions[0] as QuizMcqQuestion).options[3]!,
        (scenarioAQuizFixture.questions[0] as QuizMcqQuestion).options[1]!, // still q1Opt2Id
      ],
    },
    ...scenarioAQuizFixture.questions.slice(1),
  ],
};

/**
 * Scenario C (Synthetic) — True/false question with correctAnswer: false (100 units).
 */
export const scenarioCTrueFalseQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioC.quizId,
  kind: "quiz",
  title: "Synthetic True/False Concept Check",
  sourceReferences: [],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioC.q1Id,
      kind: "trueFalse",
      prompt: textContent(
        "Dijkstra's algorithm guarantees shortest paths when graphs contain negative edge weights.",
      ),
      correctAnswer: false,
      sourceReferences: [],
      cognitiveLevel: "understand",
      difficulty: "easy",
      marksHundredths: 100,
      explanation: textContent(
        "Greedy relaxation can finalize a vertex before discovering a cheaper negative-weight path.",
      ),
    },
  ],
};

/**
 * Scenario D (Synthetic) — Single blank, one accepted answer (100 units).
 */
export const scenarioDSingleBlankQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioD.quizId,
  kind: "quiz",
  title: "Synthetic Single-Blank BST Quiz",
  sourceReferences: [],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioD.q1Id,
      kind: "fillInBlank",
      blankSentence: {
        before: [{ type: "text", text: "In-order traversal of a BST visits keys in " }],
        after: [{ type: "text", text: " order." }],
      },
      acceptedAnswers: ["sorted"],
      matchingPolicy: { caseSensitive: false, trimWhitespace: true },
      sourceReferences: [],
      cognitiveLevel: "remember",
      difficulty: "easy",
      marksHundredths: 100,
      explanation: textContent(
        "Visiting left subtree, node, then right subtree yields ascending sorted keys.",
      ),
    },
  ],
};

/**
 * Scenario E (Synthetic) — Single blank with optional context, multiple accepted answers,
 * and literal special characters ("O(n*log n)", "O(n log n)") (100 units).
 */
export const scenarioEMultiBlankQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioE.quizId,
  kind: "quiz",
  title: "Synthetic Multi-Alternative Fill-in-the-Blank Quiz",
  sourceReferences: [],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioE.q1Id,
      kind: "fillInBlank",
      context: {
        blocks: [
          {
            type: "paragraph",
            inlines: [
              {
                type: "text",
                text: "Consider standard top-down merge sort on an array of n items:",
              },
            ],
          },
          {
            type: "blockMath",
            latex: "T(n) = 2T(n/2) + \\Theta(n)",
          },
        ],
      },
      blankSentence: {
        before: [{ type: "text", text: "Its worst-case asymptotic time complexity is " }],
        after: [{ type: "text", text: " (literal notation without wildcards)." }],
      },
      acceptedAnswers: ["O(n*log n)", "O(n log n)"],
      matchingPolicy: { caseSensitive: true, trimWhitespace: true },
      sourceReferences: [],
      cognitiveLevel: "apply",
      difficulty: "medium",
      marksHundredths: 100,
      explanation: textContent("By Master Theorem Case 2, the recurrence solves to O(n log n)."),
    },
  ],
};

/**
 * Scenario F (Synthetic) — Model-answer short question with descriptive guidance (300 units).
 */
export const scenarioFModelAnswerQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioF.quizId,
  kind: "quiz",
  title: "Synthetic Conceptual Short-Answer Quiz",
  sourceReferences: [],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioF.q1Id,
      kind: "shortAnswer",
      prompt: textContent(
        "Briefly explain why high load factors degrade hash table lookup performance.",
      ),
      answer: {
        mode: "modelAnswer",
        modelAnswer: textContent(
          "Higher load factors increase key collisions, lengthening probe sequences or bucket chains toward O(n).",
        ),
        guidance: textContent(
          "Award full credit when collisions and chain/probe length growth are explained.",
        ),
      },
      sourceReferences: [],
      cognitiveLevel: "analyze",
      difficulty: "medium",
      marksHundredths: 300,
      explanation: textContent("Rehashing keeps average bucket length bounded near O(1)."),
    },
  ],
};

/**
 * Scenario G (Synthetic) — Mixed-type canonical quiz with heterogeneous marks:
 * MCQ (100) + True/False (100) + Fill-in-Blank (150) + Exact SA (150) + Model-Answer SA (200) = 700 units.
 * Valid canonical QuizAssessment; intentionally does NOT conform to a uniform 1-mark config.
 */
export const scenarioGMixedCanonicalQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioG.quizId,
  kind: "quiz",
  title: "Synthetic Mixed-Type Canonical Quiz (7 Marks)",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioG.qMcqId,
      kind: "mcq",
      prompt: textContent("Which traversal visits the root node before its subtrees?"),
      options: [
        { id: QUIZ_FIXTURE_IDS.scenarioG.qMcqOpt1Id, content: textContent("Pre-order") },
        { id: QUIZ_FIXTURE_IDS.scenarioG.qMcqOpt2Id, content: textContent("In-order") },
        { id: QUIZ_FIXTURE_IDS.scenarioG.qMcqOpt3Id, content: textContent("Post-order") },
        { id: QUIZ_FIXTURE_IDS.scenarioG.qMcqOpt4Id, content: textContent("Level-order") },
      ],
      correctOptionId: QUIZ_FIXTURE_IDS.scenarioG.qMcqOpt1Id,
      sourceReferences: [],
      cognitiveLevel: "remember",
      marksHundredths: 100,
      explanation: textContent("Pre-order processes Root, Left, Right."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioG.qTfId,
      kind: "trueFalse",
      prompt: textContent(
        "A complete binary tree of height h can be stored compactly in an array.",
      ),
      correctAnswer: true,
      sourceReferences: [],
      cognitiveLevel: "understand",
      marksHundredths: 100,
      explanation: textContent("Complete trees fill levels left-to-right without gaps."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioG.qFibId,
      kind: "fillInBlank",
      blankSentence: {
        before: [{ type: "text", text: "The LIFO linear structure used for call frames is a " }],
        after: [{ type: "text", text: "." }],
      },
      acceptedAnswers: ["stack", "call stack"],
      matchingPolicy: { caseSensitive: false, trimWhitespace: true },
      sourceReferences: [],
      cognitiveLevel: "remember",
      marksHundredths: 150,
      explanation: textContent("Activation records are pushed on call and popped on return."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioG.qExactSaId,
      kind: "shortAnswer",
      prompt: textContent("Name the standard C pointer type for a mutable character buffer."),
      answer: {
        mode: "exact",
        acceptedAnswers: ["char*", "char *"],
        matchingPolicy: { caseSensitive: true, trimWhitespace: true },
      },
      sourceReferences: [],
      cognitiveLevel: "apply",
      marksHundredths: 150,
      explanation: textContent("Literal asterisk notation char* denotes pointer to char."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioG.qModelSaId,
      kind: "shortAnswer",
      prompt: textContent(
        "Compare adjacency list and adjacency matrix representations for sparse graphs.",
      ),
      answer: {
        mode: "modelAnswer",
        modelAnswer: textContent(
          "Adjacency lists use O(V + E) memory and iterate neighbors efficiently; matrices use O(V^2) space.",
        ),
        guidance: textContent("Look for explicit space comparison and sparse-graph justification."),
      },
      sourceReferences: [],
      cognitiveLevel: "analyze",
      marksHundredths: 200,
      explanation: textContent(
        "For sparse graphs where E << V^2, adjacency lists save significant memory.",
      ),
    },
  ],
};

/**
 * Scenario H (Synthetic) — Rich educational and mathematical content including nonblank malformed LaTeX.
 */
export const scenarioHRichMathQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioH.quizId,
  kind: "quiz",
  title: "Synthetic Rich Math & Formatting Quiz",
  sourceReferences: [],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioH.qMcqMathId,
      kind: "mcq",
      prompt: {
        blocks: [...formattedTextContentFixture.blocks, ...inlineMathContentFixture.blocks],
      },
      options: [
        {
          id: QUIZ_FIXTURE_IDS.scenarioH.qMcqOpt1Id,
          content: {
            blocks: [
              {
                type: "paragraph",
                inlines: [{ type: "inlineMath", latex: "x_1 \\neq x_2 \\in \\mathbb{R}" }],
              },
            ],
          },
        },
        {
          id: QUIZ_FIXTURE_IDS.scenarioH.qMcqOpt2Id,
          content: {
            blocks: [
              {
                type: "paragraph",
                inlines: [{ type: "inlineMath", latex: "x_1 = x_2 \\in \\mathbb{R}" }],
              },
            ],
          },
        },
      ],
      correctOptionId: QUIZ_FIXTURE_IDS.scenarioH.qMcqOpt1Id,
      sourceReferences: [],
      marksHundredths: 100,
      explanation: blockMathContentFixture,
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioH.qFibMathId,
      kind: "fillInBlank",
      blankSentence: {
        before: [
          { type: "text", text: "For " },
          { type: "inlineMath", latex: "f(x)=x^2" },
          { type: "text", text: ", the derivative is " },
        ],
        after: [{ type: "text", text: "." }],
      },
      acceptedAnswers: ["2x"],
      matchingPolicy: { caseSensitive: true, trimWhitespace: true },
      sourceReferences: [],
      marksHundredths: 100,
      explanation: {
        blocks: [
          {
            type: "paragraph",
            inlines: [
              { type: "text", text: "By the power rule, " },
              { type: "inlineMath", latex: "\\frac{d}{dx}(x^2) = 2x" },
              { type: "text", text: "." },
            ],
          },
        ],
      },
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioH.qModelMathId,
      kind: "shortAnswer",
      prompt: malformedLatexContentFixture,
      answer: {
        mode: "modelAnswer",
        modelAnswer: blockMathContentFixture,
      },
      sourceReferences: [],
      marksHundredths: 200,
      explanation: malformedLatexContentFixture,
    },
  ],
};

/**
 * Scenario I (Synthetic) — Source-grounded quiz with quiz-level and question-level references.
 */
export const scenarioISourcedQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioI.quizId,
  kind: "quiz",
  title: "Synthetic Source-Grounded Quiz",
  sourceReferences: [
    { documentId: FIXTURE_IDS.readablePdf.documentId },
    {
      documentId: FIXTURE_IDS.readablePptx.documentId,
      segmentId: FIXTURE_IDS.readablePptx.segment1Id,
    },
  ],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioI.q1Id,
      kind: "trueFalse",
      prompt: textContent("Source provenance links survive edits unless deliberately removed."),
      correctAnswer: true,
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: FIXTURE_IDS.readablePdf.segment2Id,
        },
      ],
      marksHundredths: 100,
      explanation: textContent("Preserving available references supports educator traceability."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioI.q2Id,
      kind: "trueFalse",
      prompt: textContent("A document-level reference requires a segmentId."),
      correctAnswer: false,
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readableDocx.documentId,
          segmentId: FIXTURE_IDS.readableDocx.segment1Id,
        },
      ],
      marksHundredths: 100,
      explanation: textContent("Omitting segmentId represents a document-level reference."),
    },
  ],
};

/**
 * Scenario J (Synthetic) — Fractional allocations: 50 + 125 + 175 + 150 = 500 units (5 marks).
 */
export const scenarioJFractionalQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.scenarioJ.quizId,
  kind: "quiz",
  title: "Synthetic Fractional-Mark Quiz",
  sourceReferences: [],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.scenarioJ.q1Id,
      kind: "trueFalse",
      prompt: textContent("0.5 marks equals 50 integer hundredths."),
      correctAnswer: true,
      sourceReferences: [],
      marksHundredths: 50,
      explanation: textContent("MARK_UNITS_PER_MARK is 100."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioJ.q2Id,
      kind: "trueFalse",
      prompt: textContent("1.25 marks equals 125 integer hundredths."),
      correctAnswer: true,
      sourceReferences: [],
      marksHundredths: 125,
      explanation: textContent("1.25 * 100 = 125."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioJ.q3Id,
      kind: "trueFalse",
      prompt: textContent("1.75 marks equals 175 integer hundredths."),
      correctAnswer: true,
      sourceReferences: [],
      marksHundredths: 175,
      explanation: textContent("1.75 * 100 = 175."),
    },
    {
      id: QUIZ_FIXTURE_IDS.scenarioJ.q4Id,
      kind: "trueFalse",
      prompt: textContent("1.5 marks equals 150 integer hundredths."),
      correctAnswer: true,
      sourceReferences: [],
      marksHundredths: 150,
      explanation: textContent("1.5 * 100 = 150."),
    },
  ],
};

/**
 * Conforming Uniform 5-Question Mixed-Type Quiz (5 x 100 = 500 units).
 * Conforms strictly to uniformMixedQuizConfigFixture (omitted default -> 100 units).
 */
export const conformingUniformMixedQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.conformingUniform.quizId,
  kind: "quiz",
  title: "Synthetic Algorithms Formative Quiz (Uniform 1-Mark Default)",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
      kind: "mcq",
      prompt: textContent("Which structure implements LIFO ordering?"),
      options: [
        { id: QUIZ_FIXTURE_IDS.conformingUniform.qMcqOpt1Id, content: textContent("Queue") },
        { id: QUIZ_FIXTURE_IDS.conformingUniform.qMcqOpt2Id, content: textContent("Stack") },
        { id: QUIZ_FIXTURE_IDS.conformingUniform.qMcqOpt3Id, content: textContent("Graph") },
        { id: QUIZ_FIXTURE_IDS.conformingUniform.qMcqOpt4Id, content: textContent("Set") },
      ],
      correctOptionId: QUIZ_FIXTURE_IDS.conformingUniform.qMcqOpt2Id,
      sourceReferences: [],
      cognitiveLevel: "remember",
      difficulty: "easy",
      marksHundredths: 100,
      explanation: textContent("A stack removes the most recently inserted element first."),
    },
    {
      id: QUIZ_FIXTURE_IDS.conformingUniform.qTfId,
      kind: "trueFalse",
      prompt: textContent("An undirected tree with n vertices always has n - 1 edges."),
      correctAnswer: true,
      sourceReferences: [],
      cognitiveLevel: "understand",
      difficulty: "medium",
      marksHundredths: 100,
      explanation: textContent("Connected acyclic graphs on n vertices have exactly n - 1 edges."),
    },
    {
      id: QUIZ_FIXTURE_IDS.conformingUniform.qFibId,
      kind: "fillInBlank",
      blankSentence: {
        before: [{ type: "text", text: "Binary search requires the input array to be " }],
        after: [{ type: "text", text: "." }],
      },
      acceptedAnswers: ["sorted"],
      matchingPolicy: { caseSensitive: false, trimWhitespace: true },
      sourceReferences: [],
      cognitiveLevel: "remember",
      marksHundredths: 100,
      explanation: textContent("Order monotonicity allows discarding half the array per step."),
    },
    {
      id: QUIZ_FIXTURE_IDS.conformingUniform.qExactSaId,
      kind: "shortAnswer",
      prompt: textContent("What is the average lookup complexity of a well-sized hash table?"),
      answer: {
        mode: "exact",
        acceptedAnswers: ["O(1)", "constant time"],
        matchingPolicy: { caseSensitive: false, trimWhitespace: true },
      },
      sourceReferences: [],
      cognitiveLevel: "apply",
      difficulty: "hard",
      marksHundredths: 100,
      explanation: textContent("With bounded load factor, expected bucket search is O(1)."),
    },
    {
      id: QUIZ_FIXTURE_IDS.conformingUniform.qModelSaId,
      kind: "shortAnswer",
      prompt: textContent("Explain why merge sort requires auxiliary memory on arrays."),
      answer: {
        mode: "modelAnswer",
        modelAnswer: textContent(
          "Merging two sorted subarrays cleanly uses an O(n) temporary buffer.",
        ),
        guidance: textContent("Credit accurate explanation of non-in-place merge buffer."),
      },
      sourceReferences: [],
      cognitiveLevel: "analyze",
      marksHundredths: 100,
      explanation: textContent(
        "Standard merge sort trades O(n) extra space for guaranteed O(n log n) time.",
      ),
    },
  ],
};

/**
 * Conforming Custom-Default Quiz (2 x 250 = 500 units).
 * Conforms strictly to customDefaultQuizConfigFixture.
 */
export const conformingCustomDefaultQuizFixture: QuizAssessment = {
  id: QUIZ_FIXTURE_IDS.conformingCustomDefault.quizId,
  kind: "quiz",
  title: "Synthetic Database Concepts Check (2.5 Marks Each)",
  sourceReferences: [{ documentId: FIXTURE_IDS.readableDocx.documentId }],
  questions: [
    {
      id: QUIZ_FIXTURE_IDS.conformingCustomDefault.q1Id,
      kind: "trueFalse",
      prompt: textContent("Every BCNF schema is also in 3NF."),
      correctAnswer: true,
      sourceReferences: [],
      marksHundredths: 250,
      explanation: textContent("BCNF is strictly stronger than 3NF."),
    },
    {
      id: QUIZ_FIXTURE_IDS.conformingCustomDefault.q2Id,
      kind: "shortAnswer",
      prompt: textContent(
        "State the normal form that eliminates transitive dependencies of non-prime attributes.",
      ),
      answer: {
        mode: "exact",
        acceptedAnswers: ["3NF", "Third Normal Form"],
        matchingPolicy: { caseSensitive: false, trimWhitespace: true },
      },
      sourceReferences: [],
      marksHundredths: 250,
      explanation: textContent(
        "Third Normal Form removes transitive dependencies on candidate keys.",
      ),
    },
  ],
};

/**
 * Scenario K (Synthetic) — Intentional post-generation editing starting from conformingUniformMixedQuizFixture:
 * - MCQ allocation changed 100 -> 200 and 1 distractor removed (4 -> 3 options)
 * - Original True/False removed
 * - Added new True/False (150 units) with cognitiveLevel "evaluate" (outside config's levels)
 * - Reordered questions
 * Expected: 5 questions, Total = 200 + 100 + 100 + 100 + 150 = 650 units;
 * internally valid under QuizAssessmentSchema, fails conformity against uniformMixedQuizConfigFixture.
 */
export const scenarioKPostGenerationEditedQuizFixture: QuizAssessment = {
  ...conformingUniformMixedQuizFixture,
  questions: [
    conformingUniformMixedQuizFixture.questions[2]!, // fillInBlank (100)
    {
      ...(conformingUniformMixedQuizFixture.questions[0] as QuizMcqQuestion),
      options: (conformingUniformMixedQuizFixture.questions[0] as QuizMcqQuestion).options.slice(
        0,
        3,
      ), // qMcqOpt2Id remains present; 3 options valid
      marksHundredths: 200,
    },
    conformingUniformMixedQuizFixture.questions[3]!, // exact shortAnswer (100)
    conformingUniformMixedQuizFixture.questions[4]!, // modelAnswer shortAnswer (100)
    {
      id: QUIZ_FIXTURE_IDS.conformingUniform.kAddedTfId,
      kind: "trueFalse",
      prompt: textContent("Educators may edit quiz drafts freely after handoff to Module 3."),
      correctAnswer: true,
      sourceReferences: [],
      cognitiveLevel: "evaluate",
      marksHundredths: 150,
      explanation: textContent(
        "Post-handoff edits are governed by internal QuizAssessment validity.",
      ),
    },
  ],
};

/**
 * Scenario L (Synthetic) — Representative valid replacements for all 4 question kinds and both short-answer modes.
 */
export const scenarioLMcqReplacementFixture: QuizMcqQuestion = {
  id: QUIZ_FIXTURE_IDS.conformingUniform.qMcqId,
  kind: "mcq",
  prompt: textContent("Which data structure supports O(1) push and pop at one end?"),
  options: [
    { id: QUIZ_FIXTURE_IDS.conformingUniform.lNewOpt1Id, content: textContent("Stack") },
    {
      id: QUIZ_FIXTURE_IDS.conformingUniform.lNewOpt2Id,
      content: textContent("Binary search tree"),
    },
    { id: QUIZ_FIXTURE_IDS.conformingUniform.lNewOpt3Id, content: textContent("Adjacency matrix") },
    { id: QUIZ_FIXTURE_IDS.conformingUniform.lNewOpt4Id, content: textContent("Bloom filter") },
  ],
  correctOptionId: QUIZ_FIXTURE_IDS.conformingUniform.lNewOpt1Id,
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment2Id,
    },
  ],
  cognitiveLevel: "understand",
  difficulty: "medium",
  marksHundredths: 100,
  explanation: textContent("Stacks perform constant-time top insertion and removal."),
};

export const scenarioLTrueFalseReplacementFixture: QuizTrueFalseQuestion = {
  id: QUIZ_FIXTURE_IDS.conformingUniform.qTfId,
  kind: "trueFalse",
  prompt: textContent("Removing any edge from a tree disconnects the graph."),
  correctAnswer: true,
  sourceReferences: [],
  cognitiveLevel: "apply",
  marksHundredths: 100,
  explanation: textContent("Every edge in a tree is a bridge."),
};

export const scenarioLFillInBlankReplacementFixture: QuizFillInBlankQuestion = {
  id: QUIZ_FIXTURE_IDS.conformingUniform.qFibId,
  kind: "fillInBlank",
  blankSentence: {
    before: [{ type: "text", text: "Each step of binary search divides the search space by " }],
    after: [{ type: "text", text: "." }],
  },
  acceptedAnswers: ["2", "two"],
  matchingPolicy: { caseSensitive: false, trimWhitespace: true },
  sourceReferences: [],
  cognitiveLevel: "understand",
  marksHundredths: 100,
  explanation: textContent("Halving the range gives logarithmic time complexity."),
};

export const scenarioLExactShortAnswerReplacementFixture: QuizShortAnswerQuestion = {
  id: QUIZ_FIXTURE_IDS.conformingUniform.qExactSaId,
  kind: "shortAnswer",
  prompt: textContent("What is the worst-case time complexity of searching an unbalanced BST?"),
  answer: {
    mode: "exact",
    acceptedAnswers: ["O(n)", "linear time"],
    matchingPolicy: { caseSensitive: false, trimWhitespace: true },
  },
  sourceReferences: [],
  cognitiveLevel: "apply",
  marksHundredths: 100,
  explanation: textContent("A degenerate BST behaves like a linked list of height n."),
};

export const scenarioLModelShortAnswerReplacementFixture: QuizShortAnswerQuestion = {
  id: QUIZ_FIXTURE_IDS.conformingUniform.qModelSaId,
  kind: "shortAnswer",
  prompt: textContent("Explain why quicksort is often faster in practice than merge sort."),
  answer: {
    mode: "modelAnswer",
    modelAnswer: textContent(
      "In-place partitioning improves CPU cache locality and avoids O(n) buffer allocation.",
    ),
  },
  sourceReferences: [],
  cognitiveLevel: "analyze",
  marksHundredths: 100,
  explanation: textContent("Cache efficiency and small constant factors dominate typical inputs."),
};
