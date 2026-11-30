/**
 * Deterministic synthetic RFC 4122 / RFC 9562 UUID v4 identifiers for PF-02.5 quiz fixtures.
 * Every identifier contains hexadecimal letters (a-f) so case-insensitivity tests exercise
 * genuine textual casing differences. Quiz roots, questions, and MCQ options are disjoint.
 */
export const QUIZ_FIXTURE_IDS = {
  // Scenario A & B — MCQ-only quiz (4 MCQs x 4 options each = 400 units)
  scenarioA: {
    quizId: "aa100000-000a-4a01-8a01-0000000000a1",
    q1Id: "aa100000-000a-4a11-9a11-0000000000a1",
    q1Opt1Id: "ab100000-000a-4a11-aa11-0000000000b1",
    q1Opt2Id: "ab100000-000a-4a11-ba11-0000000000b2",
    q1Opt3Id: "ab100000-000a-4a11-8a11-0000000000b3",
    q1Opt4Id: "ab100000-000a-4a11-9a11-0000000000b4",
    q2Id: "aa100000-000a-4a12-9a12-0000000000a2",
    q2Opt1Id: "ab100000-000a-4a12-aa12-0000000000b1",
    q2Opt2Id: "ab100000-000a-4a12-ba12-0000000000b2",
    q2Opt3Id: "ab100000-000a-4a12-8a12-0000000000b3",
    q2Opt4Id: "ab100000-000a-4a12-9a12-0000000000b4",
    q3Id: "aa100000-000a-4a13-9a13-0000000000a3",
    q3Opt1Id: "ab100000-000a-4a13-aa13-0000000000b1",
    q3Opt2Id: "ab100000-000a-4a13-ba13-0000000000b2",
    q3Opt3Id: "ab100000-000a-4a13-8a13-0000000000b3",
    q3Opt4Id: "ab100000-000a-4a13-9a13-0000000000b4",
    q4Id: "aa100000-000a-4a14-9a14-0000000000a4",
    q4Opt1Id: "ab100000-000a-4a14-aa14-0000000000b1",
    q4Opt2Id: "ab100000-000a-4a14-ba14-0000000000b2",
    q4Opt3Id: "ab100000-000a-4a14-8a14-0000000000b3",
    q4Opt4Id: "ab100000-000a-4a14-9a14-0000000000b4",
  },

  // Scenario C — True/false (100 units)
  scenarioC: {
    quizId: "aa200000-000c-4c01-8c01-0000000000c1",
    q1Id: "aa200000-000c-4c11-9c11-0000000000c1",
  },

  // Scenario D — Single blank, one accepted answer (100 units)
  scenarioD: {
    quizId: "aa300000-000d-4d01-8d01-0000000000d1",
    q1Id: "aa300000-000d-4d11-9d11-0000000000d1",
  },

  // Scenario E — Single blank, multiple accepted answers + literal special chars (100 units)
  scenarioE: {
    quizId: "aa400000-000e-4e01-8e01-0000000000e1",
    q1Id: "aa400000-000e-4e11-9e11-0000000000e1",
  },

  // Scenario F — Model-answer short question (300 units)
  scenarioF: {
    quizId: "aa500000-000f-4f01-8f01-0000000000f1",
    q1Id: "aa500000-000f-4f11-9f11-0000000000f1",
  },

  // Scenario G — Mixed-type canonical quiz (100 + 100 + 150 + 150 + 200 = 700 units)
  scenarioG: {
    quizId: "aa600000-0001-4a01-8a01-0000000000a1",
    qMcqId: "aa600000-0001-4a11-9a11-0000000000a1",
    qMcqOpt1Id: "ab600000-0001-4a11-aa11-0000000000b1",
    qMcqOpt2Id: "ab600000-0001-4a11-ba11-0000000000b2",
    qMcqOpt3Id: "ab600000-0001-4a11-8a11-0000000000b3",
    qMcqOpt4Id: "ab600000-0001-4a11-9a11-0000000000b4",
    qTfId: "aa600000-0001-4a12-9a12-0000000000a2",
    qFibId: "aa600000-0001-4a13-9a13-0000000000a3",
    qExactSaId: "aa600000-0001-4a14-9a14-0000000000a4",
    qModelSaId: "aa600000-0001-4a15-9a15-0000000000a5",
  },

  // Scenario H — Rich educational & mathematical content
  scenarioH: {
    quizId: "aa700000-0002-4b01-8b01-0000000000b1",
    qMcqMathId: "aa700000-0002-4b11-9b11-0000000000b1",
    qMcqOpt1Id: "ab700000-0002-4b11-ab11-0000000000b1",
    qMcqOpt2Id: "ab700000-0002-4b11-bb11-0000000000b2",
    qFibMathId: "aa700000-0002-4b12-9b12-0000000000b2",
    qModelMathId: "aa700000-0002-4b13-9b13-0000000000b3",
  },

  // Scenario I — Source-grounded quiz
  scenarioI: {
    quizId: "aa800000-0003-4c01-8c01-0000000000c1",
    q1Id: "aa800000-0003-4c11-9c11-0000000000c1",
    q2Id: "aa800000-0003-4c12-9c12-0000000000c2",
  },

  // Scenario J — Fractional allocations (50 + 125 + 175 + 150 = 500 units)
  scenarioJ: {
    quizId: "aa900000-0004-4d01-8d01-0000000000d1",
    q1Id: "aa900000-0004-4d11-9d11-0000000000d1",
    q2Id: "aa900000-0004-4d12-9d12-0000000000d2",
    q3Id: "aa900000-0004-4d13-9d13-0000000000d3",
    q4Id: "aa900000-0004-4d14-9d14-0000000000d4",
  },

  // Conforming uniform 5-question mixed-type quiz (5 x 100 = 500 units) + Scenario K & L
  conformingUniform: {
    quizId: "ac100000-0005-4e01-8e01-0000000000e1",
    qMcqId: "ac100000-0005-4e11-9e11-0000000000e1",
    qMcqOpt1Id: "ad100000-0005-4e11-ae11-0000000000f1",
    qMcqOpt2Id: "ad100000-0005-4e11-be11-0000000000f2",
    qMcqOpt3Id: "ad100000-0005-4e11-8e11-0000000000f3",
    qMcqOpt4Id: "ad100000-0005-4e11-9e11-0000000000f4",
    qTfId: "ac100000-0005-4e12-9e12-0000000000e2",
    qFibId: "ac100000-0005-4e13-9e13-0000000000e3",
    qExactSaId: "ac100000-0005-4e14-9e14-0000000000e4",
    qModelSaId: "ac100000-0005-4e15-9e15-0000000000e5",
    // Scenario K added question
    kAddedTfId: "ac100000-0005-4e20-ae20-0000000000ef",
    // Scenario L replacement MCQ fresh option IDs
    lNewOpt1Id: "ad100000-0005-4e31-ae31-0000000000a1",
    lNewOpt2Id: "ad100000-0005-4e32-be32-0000000000a2",
    lNewOpt3Id: "ad100000-0005-4e33-8e33-0000000000a3",
    lNewOpt4Id: "ad100000-0005-4e34-9e34-0000000000a4",
  },

  // Conforming explicit custom-default quiz (2 x 250 = 500 units)
  conformingCustomDefault: {
    quizId: "ac200000-0006-4f01-8f01-0000000000f1",
    q1Id: "ac200000-0006-4f11-9f11-0000000000f1",
    q2Id: "ac200000-0006-4f12-9f12-0000000000f2",
  },

  // Extra valid UUIDs for negative tests
  extra: {
    unknownId: "fe000000-0000-4e00-8e00-0000000000fe",
    extraQId: "fe100000-0000-4e10-9e10-0000000000f1",
    extraOpt1Id: "fe200000-0000-4e20-ae20-0000000000f2",
    extraOpt2Id: "fe300000-0000-4e30-be30-0000000000f3",
  },
} as const;
