import type {
  ExamAssessment,
  ExamLeafQuestion,
  ExamMarkingGuidance,
  PortableContent,
} from "../../../src/index.js";
import {
  blockMathContentFixture,
  formattedTextContentFixture,
  inlineMathContentFixture,
  multiParagraphContentFixture,
  plainTextContentFixture,
} from "../assessments/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { EXAM_FIXTURE_IDS } from "./ids.js";

function textContent(text: string): PortableContent {
  return {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
  };
}

function descriptiveMarking(answer: string, guidance: string): ExamMarkingGuidance {
  return {
    mode: "descriptive",
    modelAnswer: textContent(answer),
    guidance: textContent(guidance),
  };
}

/**
 * Scenario A (Synthetic) — Flat compulsory examination: 5 + 5 + 10 + 10 = 30 marks (3000 hundredths).
 */
export const scenarioAAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioA.assessmentId,
  kind: "exam",
  title: "Synthetic CAT304 Midterm Examination (Flat Compulsory)",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  blueprintId: EXAM_FIXTURE_IDS.scenarioA.blueprintId,
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioA.section1Id,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioA.bpSection1Id,
      title: "Compulsory Questions",
      instructions: textContent("Answer all four questions."),
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioA.q1Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioA.bpSlot1Id,
          prompt: plainTextContentFixture,
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment1Id,
            },
          ],
          cognitiveLevel: "remember",
          difficulty: "easy",
          marksHundredths: 500,
          marking: descriptiveMarking(
            "BFS explores level by level using a queue; DFS explores depth-first using a stack or recursion.",
            "Award marks for accurate traversal order, data structure, and edge-handling contrast.",
          ),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioA.q2Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioA.bpSlot2Id,
          prompt: textContent(
            "Explain why topological sorting applies only to directed acyclic graphs.",
          ),
          sourceReferences: [],
          cognitiveLevel: "understand",
          difficulty: "easy",
          marksHundredths: 500,
          marking: descriptiveMarking(
            "A directed cycle creates a circular dependency with no valid linear ordering.",
            "Award marks for cycle contradiction proof or counterexample.",
          ),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioA.q3Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioA.bpSlot3Id,
          prompt: textContent(
            "Trace Dijkstra's algorithm on a weighted graph with non-negative edges.",
          ),
          sourceReferences: [],
          cognitiveLevel: "apply",
          difficulty: "medium",
          marksHundredths: 1000,
          marking: descriptiveMarking(
            "Relax outgoing edges from the minimum-distance unvisited vertex at each step.",
            "Award partial credit for accurate distance table updates.",
          ),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioA.q4Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioA.bpSlot4Id,
          prompt: textContent("Analyze the amortized cost of dynamic array doubling."),
          sourceReferences: [],
          cognitiveLevel: "analyze",
          difficulty: "hard",
          marksHundredths: 1000,
          marking: descriptiveMarking(
            "Using the aggregate or accounting method, n insertions take O(n) total work, yielding O(1) amortized cost.",
            "Award marks for rigorous accounting or potential function setup.",
          ),
        },
      ],
    },
  ],
};

/**
 * Scenario B (Synthetic) — Multiple sections: Part I (3x5 = 15) + Part II (2x15 = 30) = 45 marks.
 */
export const scenarioBAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioB.assessmentId,
  kind: "exam",
  title: "Synthetic Software Engineering Examination (Two Sections)",
  sourceReferences: [{ documentId: FIXTURE_IDS.readableDocx.documentId }],
  blueprintId: EXAM_FIXTURE_IDS.scenarioB.blueprintId,
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioB.sectionAId,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioB.bpSectionAId,
      title: "Part I — Short Structured Questions",
      instructions: formattedTextContentFixture,
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioB.qA1Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioB.bpSlotA1Id,
          prompt: textContent("Define cohesion and coupling in modular software design."),
          sourceReferences: [],
          difficulty: "easy",
          marksHundredths: 500,
          marking: descriptiveMarking(
            "Cohesion measures intra-module focus; coupling measures inter-module dependency.",
            "Award 2.5 marks per accurately defined concept with examples.",
          ),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioB.qA2Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioB.bpSlotA2Id,
          prompt: textContent("Distinguish verification from validation."),
          sourceReferences: [],
          difficulty: "medium",
          marksHundredths: 500,
          marking: descriptiveMarking(
            "Verification checks conformance to specification; validation checks fitness for stakeholder needs.",
            "Award marks for accurate distinction and concrete example.",
          ),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioB.qA3Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioB.bpSlotA3Id,
          prompt: textContent("State two benefits of automated regression testing."),
          sourceReferences: [],
          marksHundredths: 500,
          marking: descriptiveMarking(
            "Early defect detection and safer refactoring across incremental releases.",
            "Award marks for two distinct, well-explained benefits.",
          ),
        },
      ],
    },
    {
      id: EXAM_FIXTURE_IDS.scenarioB.sectionBId,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioB.bpSectionBId,
      title: "Part II — Long Design Questions",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioB.qB1Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioB.bpSlotB1Id,
          prompt: textContent(
            "Design a modular monolith architecture for a local authoring application.",
          ),
          sourceReferences: [],
          difficulty: "hard",
          marksHundredths: 1500,
          marking: descriptiveMarking(
            "Separate runtime layers, enforce explicit module boundaries, and share contracts cleanly.",
            "Evaluate architectural boundary clarity, trade-off analysis, and maintainability.",
          ),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioB.qB2Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioB.bpSlotB2Id,
          prompt: textContent("Evaluate schema-first runtime validation at untrusted boundaries."),
          sourceReferences: [],
          difficulty: "medium",
          marksHundredths: 1500,
          marking: descriptiveMarking(
            "Runtime validation prevents malformed inputs and AI outputs from corrupting persisted state.",
            "Evaluate boundary identification, failure semantics, and type-safety alignment.",
          ),
        },
      ],
    },
  ],
};

/**
 * Scenario C (Synthetic) — Promptless parent container: (a) 4 + (b) 6 = 10 marks.
 */
export const scenarioCAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioC.assessmentId,
  kind: "exam",
  title: "Synthetic Promptless Container Examination",
  sourceReferences: [],
  blueprintId: EXAM_FIXTURE_IDS.scenarioC.blueprintId,
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioC.section1Id,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioC.bpSection1Id,
      title: "Structured Question",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioC.group1Id,
          kind: "group",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioC.bpGroup1Id,
          sourceReferences: [],
          children: [
            {
              id: EXAM_FIXTURE_IDS.scenarioC.partAId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioC.bpPartAId,
              prompt: textContent("Define deadlock in concurrent operating systems."),
              sourceReferences: [],
              marksHundredths: 400,
              marking: descriptiveMarking(
                "Deadlock is a permanent blocking state where processes wait cyclically for resources.",
                "Award marks for definition and the four Coffman conditions.",
              ),
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioC.partBId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioC.bpPartBId,
              prompt: textContent("Compare deadlock prevention with deadlock avoidance."),
              sourceReferences: [],
              marksHundredths: 600,
              marking: descriptiveMarking(
                "Prevention eliminates a necessary condition statically; avoidance dynamically checks safe states.",
                "Award marks for accurate mechanism contrast and resource-utilization trade-off.",
              ),
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario D (Synthetic) — Three-level hierarchy: Q1 -> (a) -> [(i) 3, (ii) 5] (=8), (b) 7 -> total 15 marks.
 */
export const scenarioDAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioD.assessmentId,
  kind: "exam",
  title: "Synthetic Three-Level Hierarchy Examination",
  sourceReferences: [],
  blueprintId: EXAM_FIXTURE_IDS.scenarioD.blueprintId,
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioD.section1Id,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioD.bpSection1Id,
      title: "Database Normalization",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioD.q1GroupId,
          kind: "group",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioD.bpQ1GroupId,
          prompt: multiParagraphContentFixture,
          sourceReferences: [],
          children: [
            {
              id: EXAM_FIXTURE_IDS.scenarioD.partASubGroupId,
              kind: "group",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioD.bpPartASubGroupId,
              prompt: textContent("Using the functional dependencies given above:"),
              sourceReferences: [],
              children: [
                {
                  id: EXAM_FIXTURE_IDS.scenarioD.partAiId,
                  kind: "question",
                  blueprintSlotId: EXAM_FIXTURE_IDS.scenarioD.bpPartAiId,
                  prompt: textContent("Compute the attribute closure of {A}."),
                  sourceReferences: [],
                  cognitiveLevel: "apply",
                  marksHundredths: 300,
                  marking: descriptiveMarking(
                    "{A}+ = {A, B, C}.",
                    "Award marks for step-by-step closure derivation.",
                  ),
                },
                {
                  id: EXAM_FIXTURE_IDS.scenarioD.partAiiId,
                  kind: "question",
                  blueprintSlotId: EXAM_FIXTURE_IDS.scenarioD.bpPartAiiId,
                  prompt: textContent("Identify every candidate key of relation R."),
                  sourceReferences: [],
                  cognitiveLevel: "analyze",
                  marksHundredths: 500,
                  marking: descriptiveMarking(
                    "The sole candidate key is {A, D}.",
                    "Award marks for proving superkey coverage and minimality.",
                  ),
                },
              ],
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioD.partBId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioD.bpPartBId,
              prompt: textContent("Decompose R into a lossless, dependency-preserving 3NF schema."),
              sourceReferences: [],
              cognitiveLevel: "evaluate",
              marksHundredths: 700,
              marking: descriptiveMarking(
                "R1(A, B), R2(B, C), R3(A, D).",
                "Award marks for lossless join verification and dependency preservation.",
              ),
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario E (Synthetic) — Shared introductory stimulus with provenance: 4 + 6 + 10 = 20 marks.
 */
export const scenarioEAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioE.assessmentId,
  kind: "exam",
  title: "Synthetic Shared Stimulus Examination",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  blueprintId: EXAM_FIXTURE_IDS.scenarioE.blueprintId,
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioE.section1Id,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioE.bpSection1Id,
      title: "Case Study",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioE.stimulusGroupId,
          kind: "group",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioE.bpStimulusGroupId,
          prompt: multiParagraphContentFixture,
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment2Id,
            },
          ],
          children: [
            {
              id: EXAM_FIXTURE_IDS.scenarioE.partAId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioE.bpPartAId,
              prompt: textContent("Identify the primary consistency bottleneck in the scenario."),
              sourceReferences: [],
              marksHundredths: 400,
              marking: descriptiveMarking(
                "Unbounded write contention on the shared index node.",
                "Award marks for citing the bottleneck directly from the stimulus.",
              ),
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioE.partBId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioE.bpPartBId,
              prompt: textContent("Propose a partitioning strategy suitable for the workload."),
              sourceReferences: [],
              marksHundredths: 600,
              marking: descriptiveMarking(
                "Range or hash partitioning by tenant key with bounded shard size.",
                "Award marks for key selection and skew mitigation.",
              ),
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioE.partCId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioE.bpPartCId,
              prompt: textContent("Evaluate failover behavior under a network partition."),
              sourceReferences: [],
              marksHundredths: 1000,
              marking: descriptiveMarking(
                "Quorum-based leader election preserves consistency at the expense of minority availability.",
                "Award marks for CAP trade-off analysis and split-brain prevention.",
              ),
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario F (Synthetic) — Equal-mark optional section examination:
 * Offered = 65 marks (6500), Required = 50 marks (5000).
 * Conforms strictly to scenarioFBlueprintFixture.
 */
export const scenarioFAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioF.assessmentId,
  kind: "exam",
  title: "Synthetic Final Examination Paper (65 Offered / 50 Required)",
  sourceReferences: [
    { documentId: FIXTURE_IDS.readablePdf.documentId },
    {
      documentId: FIXTURE_IDS.readableDocx.documentId,
      segmentId: FIXTURE_IDS.readableDocx.segment1Id,
    },
  ],
  blueprintId: EXAM_FIXTURE_IDS.scenarioF.blueprintId,
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioF.sectionAId,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioF.bpSectionAId,
      title: "Section A — Compulsory Questions",
      instructions: textContent("Answer ALL questions in Section A."),
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioF.q1Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ1Id,
          prompt: textContent(
            "Apply dynamic programming to compute the longest common subsequence.",
          ),
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment1Id,
            },
          ],
          cognitiveLevel: "apply",
          difficulty: "medium",
          marksHundredths: 1000,
          marking: {
            mode: "criteria",
            modelAnswer: textContent(
              "Define DP[i][j] recurrence and reconstruct the subsequence table.",
            ),
            criteria: [
              {
                id: EXAM_FIXTURE_IDS.scenarioF.q1Crit1Id,
                description: textContent("Correct recurrence relation and base cases."),
                marksHundredths: 400,
              },
              {
                id: EXAM_FIXTURE_IDS.scenarioF.q1Crit2Id,
                description: textContent("Accurate table fill and subsequence reconstruction."),
                marksHundredths: 600,
              },
            ],
          },
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.q2Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ2Id,
          prompt: textContent(
            "Analyze the worst-case behavior of quicksort under naive pivot selection.",
          ),
          sourceReferences: [],
          cognitiveLevel: "analyze",
          difficulty: "easy",
          marksHundredths: 1000,
          marking: descriptiveMarking(
            "Already-sorted input with first/last pivot yields O(n^2) comparisons.",
            "Award marks for recurrence derivation and randomized/median-of-three mitigation.",
          ),
        },
      ],
    },
    {
      id: EXAM_FIXTURE_IDS.scenarioF.sectionBId,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioF.bpSectionBId,
      title: "Section B — Optional Questions",
      instructions: textContent("Answer ANY TWO questions from Section B."),
      answeringPolicy: { mode: "choose", requiredCount: 2 },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioF.q3LeafId,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ3LeafId,
          prompt: textContent(
            "Design a fault-tolerant job scheduler and justify its scheduling invariant.",
          ),
          sourceReferences: [],
          difficulty: "hard",
          marksHundredths: 1500,
          marking: descriptiveMarking(
            "Use idempotent task keys, lease timeouts, and priority queue aging.",
            "Assess correctness under worker crash, starvation prevention, and clarity.",
          ),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.q4GroupId,
          kind: "group",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ4GroupId,
          prompt: textContent("Consider a single-machine local assessment authoring tool."),
          sourceReferences: [],
          children: [
            {
              id: EXAM_FIXTURE_IDS.scenarioF.q4aId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ4aId,
              prompt: textContent("Explain why loopback binding alone is not complete security."),
              sourceReferences: [],
              cognitiveLevel: "understand",
              marksHundredths: 600,
              marking: descriptiveMarking(
                "Loopback prevents remote network access but does not isolate local same-machine processes.",
                "Award marks for threat boundary explanation.",
              ),
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioF.q4bId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ4bId,
              prompt: textContent(
                "Evaluate path containment defenses for compiled static asset serving.",
              ),
              sourceReferences: [
                {
                  documentId: FIXTURE_IDS.readablePdf.documentId,
                  segmentId: FIXTURE_IDS.readablePdf.segment2Id,
                },
              ],
              cognitiveLevel: "evaluate",
              difficulty: "hard",
              marksHundredths: 900,
              marking: {
                mode: "criteria",
                modelAnswer: textContent(
                  "Canonicalize physical root, reject symlinks/junctions, and verify target stays within root.",
                ),
                criteria: [
                  {
                    id: EXAM_FIXTURE_IDS.scenarioF.q4bCrit1Id,
                    description: textContent("Canonical root resolution and traversal defense."),
                    marksHundredths: 400,
                  },
                  {
                    id: EXAM_FIXTURE_IDS.scenarioF.q4bCrit2Id,
                    description: textContent(
                      "Symlink/junction rejection and sanitized error responses.",
                    ),
                    marksHundredths: 500,
                  },
                ],
              },
            },
          ],
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.q5GroupId,
          kind: "group",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ5GroupId,
          sourceReferences: [],
          children: [
            {
              id: EXAM_FIXTURE_IDS.scenarioF.q5aId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ5aId,
              prompt: textContent(
                "Explain why integer hundredths avoid floating-point mark drift.",
              ),
              sourceReferences: [],
              marksHundredths: 500,
              marking: descriptiveMarking(
                "Binary floating-point cannot represent 0.1 or 0.25-derived sums uniformly without rounding drift.",
                "Award marks for exact representation explanation.",
              ),
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioF.q5bId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ5bId,
              prompt: textContent(
                "Describe why stable UUIDs should be decoupled from display numbering.",
              ),
              sourceReferences: [],
              marksHundredths: 500,
              marking: descriptiveMarking(
                "Reordering questions changes labels like 1(a) without breaking answer or rubric links.",
                "Award marks for reference stability during edits.",
              ),
            },
            {
              id: EXAM_FIXTURE_IDS.scenarioF.q5cId,
              kind: "question",
              blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ5cId,
              prompt: textContent("Explain why AI outputs require runtime schema validation."),
              sourceReferences: [],
              marksHundredths: 500,
              marking: descriptiveMarking(
                "Compile-time types vanish at runtime; LLMs can emit invalid structures or totals.",
                "Award marks for boundary validation rationale.",
              ),
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario G (Synthetic) — Fractional marks: 1.5 + 2.25 + 3.75 + 2.5 = 10 marks (1000 hundredths),
 * including 2.25-mark question with criteria 0.75 (75) + 1.5 (150) = 225.
 */
export const scenarioGAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioG.assessmentId,
  kind: "exam",
  title: "Synthetic Fractional Marks Examination",
  sourceReferences: [],
  blueprintId: EXAM_FIXTURE_IDS.scenarioG.blueprintId,
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioG.section1Id,
      blueprintSectionId: EXAM_FIXTURE_IDS.scenarioG.bpSection1Id,
      title: "Short Calculation Questions",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioG.q1Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioG.bpQ1Id,
          prompt: textContent("Convert 0.375 decimal to binary."),
          sourceReferences: [],
          marksHundredths: 150,
          marking: descriptiveMarking("0.011_2.", "Award 1.5 marks for exact binary conversion."),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioG.q2Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioG.bpQ2Id,
          prompt: textContent("Compute the expected value of a biased coin toss with P(H)=0.75."),
          sourceReferences: [],
          marksHundredths: 225,
          marking: {
            mode: "criteria",
            modelAnswer: textContent("E[X] = 1(0.75) + 0(0.25) = 0.75."),
            criteria: [
              {
                id: EXAM_FIXTURE_IDS.scenarioG.q2Crit1Id,
                description: textContent("Correct expectation formula setup."),
                marksHundredths: 75,
              },
              {
                id: EXAM_FIXTURE_IDS.scenarioG.q2Crit2Id,
                description: textContent("Correct numerical evaluation."),
                marksHundredths: 150,
              },
            ],
          },
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioG.q3Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioG.bpQ3Id,
          prompt: textContent("Calculate the sample variance of {2, 4, 6}."),
          sourceReferences: [],
          marksHundredths: 375,
          marking: descriptiveMarking("Mean = 4, sample variance s^2 = 4.", "Award partial steps."),
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioG.q4Id,
          kind: "question",
          blueprintSlotId: EXAM_FIXTURE_IDS.scenarioG.bpQ4Id,
          prompt: textContent("Compute the hash table load factor for 25 keys in 10 buckets."),
          sourceReferences: [],
          marksHundredths: 250,
          marking: descriptiveMarking("Load factor alpha = 2.5.", "Award full marks for 2.5."),
        },
      ],
    },
  ],
};

/**
 * Scenario H (Synthetic) — Allocated marking criteria: 3 + 4 + 3 = 10 marks with optional notes.
 */
export const scenarioHAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioH.assessmentId,
  kind: "exam",
  title: "Synthetic Allocated Criteria Examination",
  sourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioH.section1Id,
      title: "Criteria-Graded Question",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioH.q1Id,
          kind: "question",
          prompt: textContent("Prove the correctness of binary search on a sorted array."),
          sourceReferences: [],
          marksHundredths: 1000,
          marking: {
            mode: "criteria",
            modelAnswer: textContent(
              "State loop invariant, prove initialization/maintenance/termination.",
            ),
            criteria: [
              {
                id: EXAM_FIXTURE_IDS.scenarioH.crit1Id,
                description: textContent("Exact loop invariant statement."),
                marksHundredths: 300,
              },
              {
                id: EXAM_FIXTURE_IDS.scenarioH.crit2Id,
                description: textContent("Maintenance proof for both comparison branches."),
                marksHundredths: 400,
              },
              {
                id: EXAM_FIXTURE_IDS.scenarioH.crit3Id,
                description: textContent(
                  "Termination proof via strictly shrinking search interval.",
                ),
                marksHundredths: 300,
              },
            ],
            notes: textContent("Accept equivalent recursive induction proofs."),
          },
        },
      ],
    },
  ],
};

/**
 * Scenario I (Synthetic) — Descriptive marking guidance without criterion allocations: 15 marks.
 */
export const scenarioIAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioI.assessmentId,
  kind: "exam",
  title: "Synthetic Descriptive Guidance Examination",
  sourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioI.section1Id,
      title: "Essay Section",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioI.q1Id,
          kind: "question",
          prompt: textContent(
            "Critically discuss ethical guardrails for educator-in-the-loop AI tools.",
          ),
          sourceReferences: [],
          marksHundredths: 1500,
          marking: descriptiveMarking(
            "Discuss transparency, data privacy, educator verification, and bias mitigation.",
            "Grade holistically across depth of argument, concrete examples, and structure.",
          ),
        },
      ],
    },
  ],
};

/**
 * Scenario J (Synthetic) — Mathematical PortableContent (inline + block LaTeX + math criteria): 8 marks.
 */
export const scenarioJAssessmentFixture: ExamAssessment = {
  id: EXAM_FIXTURE_IDS.scenarioJ.assessmentId,
  kind: "exam",
  title: "Synthetic Mathematical Content Examination",
  sourceReferences: [],
  sections: [
    {
      id: EXAM_FIXTURE_IDS.scenarioJ.section1Id,
      title: "Calculus & Analysis",
      answeringPolicy: { mode: "all" },
      items: [
        {
          id: EXAM_FIXTURE_IDS.scenarioJ.q1Id,
          kind: "question",
          prompt: {
            blocks: [...inlineMathContentFixture.blocks, ...blockMathContentFixture.blocks],
          },
          sourceReferences: [],
          marksHundredths: 800,
          marking: {
            mode: "criteria",
            modelAnswer: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [
                    { type: "text", text: "Apply integration by parts twice to evaluate " },
                    { type: "inlineMath", latex: "\\int_0^1 x^2 e^{-x}\\,dx = 2 - \\frac{5}{e}" },
                    { type: "text", text: "." },
                  ],
                },
              ],
            },
            criteria: [
              {
                id: EXAM_FIXTURE_IDS.scenarioJ.crit1Id,
                description: {
                  blocks: [
                    {
                      type: "paragraph",
                      inlines: [
                        { type: "text", text: "Correct first integration by parts yielding " },
                        { type: "inlineMath", latex: "-x^2 e^{-x} + 2\\int x e^{-x}\\,dx" },
                      ],
                    },
                  ],
                },
                marksHundredths: 300,
              },
              {
                id: EXAM_FIXTURE_IDS.scenarioJ.crit2Id,
                description: {
                  blocks: [
                    {
                      type: "paragraph",
                      inlines: [
                        { type: "text", text: "Exact definite evaluation " },
                        { type: "inlineMath", latex: "2 - 5e^{-1}" },
                      ],
                    },
                  ],
                },
                marksHundredths: 500,
              },
            ],
          },
        },
      ],
    },
  ],
};

/**
 * Scenario K (Synthetic) — Intentional post-handoff Module 3 editing starting from Scenario F:
 * - Q1 updated from 10 (1000) to 12 (1200) marks with criteria updated consistently (400 + 600 + 200 = 1200)
 * - Added independent 5-mark (500) question without blueprintSlotId
 * - Reordered Section A items: [Q2, Q1(edited), Q_added]
 * Expected: Offered = 7200 (72), Required = 5700 (57), internally valid, fails original blueprint conformity.
 */
export const scenarioKPostHandoffEditedFixture: ExamAssessment = {
  ...scenarioFAssessmentFixture,
  sections: [
    {
      ...scenarioFAssessmentFixture.sections[0]!,
      items: [
        scenarioFAssessmentFixture.sections[0]!.items[1]!,
        {
          ...(scenarioFAssessmentFixture.sections[0]!.items[0] as ExamLeafQuestion),
          marksHundredths: 1200,
          marking: {
            mode: "criteria",
            modelAnswer: textContent(
              "Define DP[i][j] recurrence, reconstruct table, and analyze space optimization.",
            ),
            criteria: [
              {
                id: EXAM_FIXTURE_IDS.scenarioF.q1Crit1Id,
                description: textContent("Correct recurrence relation and base cases."),
                marksHundredths: 400,
              },
              {
                id: EXAM_FIXTURE_IDS.scenarioF.q1Crit2Id,
                description: textContent("Accurate table fill and subsequence reconstruction."),
                marksHundredths: 600,
              },
              {
                id: EXAM_FIXTURE_IDS.scenarioF.kEditedCrit3Id,
                description: textContent("Space-optimization note using two rolling rows."),
                marksHundredths: 200,
              },
            ],
          },
        },
        {
          id: EXAM_FIXTURE_IDS.scenarioF.kAddedQId,
          kind: "question",
          prompt: textContent("State one trade-off between memoization and bottom-up tabulation."),
          sourceReferences: [],
          marksHundredths: 500,
          marking: descriptiveMarking(
            "Memoization computes only reachable subproblems; tabulation avoids recursion stack overhead.",
            "Award marks for a clear trade-off contrast.",
          ),
        },
      ],
    },
    scenarioFAssessmentFixture.sections[1]!,
  ],
};

/**
 * Scenario L (Synthetic) — Valid selective leaf replacements at depths 1, 2, and 3.
 */
export const scenarioLDepth2ReplacementLeafFixture: ExamLeafQuestion = {
  id: EXAM_FIXTURE_IDS.scenarioF.q4bId,
  kind: "question",
  blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ4bId,
  prompt: textContent(
    "Evaluate strict Content-Type negotiation and sanitized error envelopes in local HTTP APIs.",
  ),
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readableDocx.documentId,
      segmentId: FIXTURE_IDS.readableDocx.segment1Id,
    },
  ],
  cognitiveLevel: "evaluate",
  difficulty: "hard",
  marksHundredths: 900,
  marking: {
    mode: "criteria",
    modelAnswer: textContent(
      "Validate media types strictly per RFC 9110 and omit stack traces from JSON errors.",
    ),
    criteria: [
      {
        id: EXAM_FIXTURE_IDS.scenarioF.lNewCrit1Id,
        description: textContent("RFC 9110 media-type validation rationale."),
        marksHundredths: 450,
      },
      {
        id: EXAM_FIXTURE_IDS.scenarioF.lNewCrit2Id,
        description: textContent("Sanitized error envelope design without internal leakage."),
        marksHundredths: 450,
      },
    ],
  },
};

export const scenarioLDepth1ReplacementLeafFixture: ExamLeafQuestion = {
  id: EXAM_FIXTURE_IDS.scenarioF.q3LeafId,
  kind: "question",
  blueprintSlotId: EXAM_FIXTURE_IDS.scenarioF.bpQ3LeafId,
  prompt: textContent(
    "Design a deterministic mock AI adapter supporting repeatable offline CI tests.",
  ),
  sourceReferences: [],
  difficulty: "hard",
  marksHundredths: 1500,
  marking: descriptiveMarking(
    "Define a provider-neutral interface, return schema-valid deterministic fixtures, and enforce runtime Zod checks.",
    "Grade across abstraction boundaries, determinism, and failure-path testability.",
  ),
};

export const scenarioLDepth3ReplacementLeafFixture: ExamLeafQuestion = {
  id: EXAM_FIXTURE_IDS.scenarioD.partAiiId,
  kind: "question",
  blueprintSlotId: EXAM_FIXTURE_IDS.scenarioD.bpPartAiiId,
  prompt: textContent("Prove that {A, D} is the unique minimal superkey of relation R."),
  sourceReferences: [],
  cognitiveLevel: "analyze",
  marksHundredths: 500,
  marking: descriptiveMarking(
    "Because D never appears on any RHS, every candidate key must contain D; {A, D}+ = {A, B, C, D}.",
    "Award marks for necessity of A and D and proof of minimality.",
  ),
};
