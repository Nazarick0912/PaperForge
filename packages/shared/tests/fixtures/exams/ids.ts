/**
 * Deterministic synthetic RFC 4122 / RFC 9562 UUID v4 identifiers for PF-02.4 examination fixtures.
 * Every identifier includes hexadecimal letters (a-f) so case-insensitivity tests exercise genuine
 * string casing differences. Blueprint, assessment, criterion, and candidate IDs are strictly disjoint.
 */
export const EXAM_FIXTURE_IDS = {
  // Scenario A — Flat compulsory examination (30 marks)
  scenarioA: {
    blueprintId: "1a000000-000a-4a01-8a01-0000000000a1",
    bpSection1Id: "1a000000-000a-4a02-9a02-0000000000a2",
    bpSlot1Id: "1a000000-000a-4a03-aa03-0000000000a3",
    bpSlot2Id: "1a000000-000a-4a04-ba04-0000000000a4",
    bpSlot3Id: "1a000000-000a-4a05-8a05-0000000000a5",
    bpSlot4Id: "1a000000-000a-4a06-9a06-0000000000a6",
    assessmentId: "5a000000-000a-4a01-8a01-0000000000a1",
    section1Id: "5a000000-000a-4a02-9a02-0000000000a2",
    q1Id: "5a000000-000a-4a03-aa03-0000000000a3",
    q2Id: "5a000000-000a-4a04-ba04-0000000000a4",
    q3Id: "5a000000-000a-4a05-8a05-0000000000a5",
    q4Id: "5a000000-000a-4a06-9a06-0000000000a6",
  },

  // Scenario B — Multi-section examination (45 marks)
  scenarioB: {
    blueprintId: "1b000000-000b-4b01-8b01-0000000000b1",
    bpSectionAId: "1b000000-000b-4b02-9b02-0000000000b2",
    bpSectionBId: "1b000000-000b-4b03-ab03-0000000000b3",
    bpSlotA1Id: "1b000000-000b-4b04-bb04-0000000000b4",
    bpSlotA2Id: "1b000000-000b-4b05-8b05-0000000000b5",
    bpSlotA3Id: "1b000000-000b-4b06-9b06-0000000000b6",
    bpSlotB1Id: "1b000000-000b-4b07-ab07-0000000000b7",
    bpSlotB2Id: "1b000000-000b-4b08-bb08-0000000000b8",
    assessmentId: "5b000000-000b-4b01-8b01-0000000000b1",
    sectionAId: "5b000000-000b-4b02-9b02-0000000000b2",
    sectionBId: "5b000000-000b-4b03-ab03-0000000000b3",
    qA1Id: "5b000000-000b-4b04-bb04-0000000000b4",
    qA2Id: "5b000000-000b-4b05-8b05-0000000000b5",
    qA3Id: "5b000000-000b-4b06-9b06-0000000000b6",
    qB1Id: "5b000000-000b-4b07-ab07-0000000000b7",
    qB2Id: "5b000000-000b-4b08-bb08-0000000000b8",
  },

  // Scenario C — Promptless parent container (4 + 6 = 10 marks)
  scenarioC: {
    blueprintId: "1c000000-000c-4c01-8c01-0000000000c1",
    bpSection1Id: "1c000000-000c-4c02-9c02-0000000000c2",
    bpGroup1Id: "1c000000-000c-4c03-ac03-0000000000c3",
    bpPartAId: "1c000000-000c-4c04-bc04-0000000000c4",
    bpPartBId: "1c000000-000c-4c05-8c05-0000000000c5",
    assessmentId: "5c000000-000c-4c01-8c01-0000000000c1",
    section1Id: "5c000000-000c-4c02-9c02-0000000000c2",
    group1Id: "5c000000-000c-4c03-ac03-0000000000c3",
    partAId: "5c000000-000c-4c04-bc04-0000000000c4",
    partBId: "5c000000-000c-4c05-8c05-0000000000c5",
  },

  // Scenario D — Three-level hierarchy (3 + 5 = 8; + 7 = 15 marks)
  scenarioD: {
    blueprintId: "1d000000-000d-4d01-8d01-0000000000d1",
    bpSection1Id: "1d000000-000d-4d02-9d02-0000000000d2",
    bpQ1GroupId: "1d000000-000d-4d03-ad03-0000000000d3",
    bpPartASubGroupId: "1d000000-000d-4d04-bd04-0000000000d4",
    bpPartAiId: "1d000000-000d-4d05-8d05-0000000000d5",
    bpPartAiiId: "1d000000-000d-4d06-9d06-0000000000d6",
    bpPartBId: "1d000000-000d-4d07-ad07-0000000000d7",
    assessmentId: "5d000000-000d-4d01-8d01-0000000000d1",
    section1Id: "5d000000-000d-4d02-9d02-0000000000d2",
    q1GroupId: "5d000000-000d-4d03-ad03-0000000000d3",
    partASubGroupId: "5d000000-000d-4d04-bd04-0000000000d4",
    partAiId: "5d000000-000d-4d05-8d05-0000000000d5",
    partAiiId: "5d000000-000d-4d06-9d06-0000000000d6",
    partBId: "5d000000-000d-4d07-ad07-0000000000d7",
  },

  // Scenario E — Shared introductory stimulus (4 + 6 + 10 = 20 marks)
  scenarioE: {
    blueprintId: "1e000000-000e-4e01-8e01-0000000000e1",
    bpSection1Id: "1e000000-000e-4e02-9e02-0000000000e2",
    bpStimulusGroupId: "1e000000-000e-4e03-ae03-0000000000e3",
    bpPartAId: "1e000000-000e-4e04-be04-0000000000e4",
    bpPartBId: "1e000000-000e-4e05-8e05-0000000000e5",
    bpPartCId: "1e000000-000e-4e06-9e06-0000000000e6",
    assessmentId: "5e000000-000e-4e01-8e01-0000000000e1",
    section1Id: "5e000000-000e-4e02-9e02-0000000000e2",
    stimulusGroupId: "5e000000-000e-4e03-ae03-0000000000e3",
    partAId: "5e000000-000e-4e04-be04-0000000000e4",
    partBId: "5e000000-000e-4e05-8e05-0000000000e5",
    partCId: "5e000000-000e-4e06-9e06-0000000000e6",
  },

  // Scenario F — Equal-mark optional section (Offered 65 / Required 50)
  scenarioF: {
    blueprintId: "1f000000-000f-4f01-8f01-0000000000f1",
    bpSectionAId: "1f000000-000f-4f02-9f02-0000000000f2",
    bpSectionBId: "1f000000-000f-4f03-af03-0000000000f3",
    bpQ1Id: "1f000000-000f-4f04-bf04-0000000000f4",
    bpQ2Id: "1f000000-000f-4f05-8f05-0000000000f5",
    bpQ3LeafId: "1f000000-000f-4f06-9f06-0000000000f6",
    bpQ4GroupId: "1f000000-000f-4f07-af07-0000000000f7",
    bpQ4aId: "1f000000-000f-4f08-bf08-0000000000f8",
    bpQ4bId: "1f000000-000f-4f09-8f09-0000000000f9",
    bpQ5GroupId: "1f000000-000f-4f0a-9f0a-0000000000fa",
    bpQ5aId: "1f000000-000f-4f0b-af0b-0000000000fb",
    bpQ5bId: "1f000000-000f-4f0c-bf0c-0000000000fc",
    bpQ5cId: "1f000000-000f-4f0d-8f0d-0000000000fd",
    assessmentId: "5f000000-000f-4f01-8f01-0000000000f1",
    sectionAId: "5f000000-000f-4f02-9f02-0000000000f2",
    sectionBId: "5f000000-000f-4f03-af03-0000000000f3",
    q1Id: "5f000000-000f-4f04-bf04-0000000000f4",
    q2Id: "5f000000-000f-4f05-8f05-0000000000f5",
    q3LeafId: "5f000000-000f-4f06-9f06-0000000000f6",
    q4GroupId: "5f000000-000f-4f07-af07-0000000000f7",
    q4aId: "5f000000-000f-4f08-bf08-0000000000f8",
    q4bId: "5f000000-000f-4f09-8f09-0000000000f9",
    q5GroupId: "5f000000-000f-4f0a-9f0a-0000000000fa",
    q5aId: "5f000000-000f-4f0b-af0b-0000000000fb",
    q5bId: "5f000000-000f-4f0c-bf0c-0000000000fc",
    q5cId: "5f000000-000f-4f0d-8f0d-0000000000fd",
    q1Crit1Id: "9f000000-000f-4f11-8f11-0000000000f1",
    q1Crit2Id: "9f000000-000f-4f12-9f12-0000000000f2",
    q4bCrit1Id: "9f000000-000f-4f13-af13-0000000000f3",
    q4bCrit2Id: "9f000000-000f-4f14-bf14-0000000000f4",
    // Scenario K added question (unassociated) & updated criterion
    kAddedQId: "5f000000-000f-4f20-8f20-0000000000fe",
    kEditedCrit3Id: "9f000000-000f-4f21-9f21-0000000000ff",
    // Scenario L replacement criterion IDs
    lNewCrit1Id: "9f000000-000f-4f31-af31-0000000000a1",
    lNewCrit2Id: "9f000000-000f-4f32-bf32-0000000000a2",
  },

  // Scenario G — Fractional marks (1.5 + 2.25 + 3.75 + 2.5 = 10 marks)
  scenarioG: {
    blueprintId: "2a000000-0001-4a11-8a11-0000000000a1",
    bpSection1Id: "2a000000-0001-4a12-9a12-0000000000a2",
    bpQ1Id: "2a000000-0001-4a13-aa13-0000000000a3",
    bpQ2Id: "2a000000-0001-4a14-ba14-0000000000a4",
    bpQ3Id: "2a000000-0001-4a15-8a15-0000000000a5",
    bpQ4Id: "2a000000-0001-4a16-9a16-0000000000a6",
    assessmentId: "6a000000-0001-4a11-8a11-0000000000a1",
    section1Id: "6a000000-0001-4a12-9a12-0000000000a2",
    q1Id: "6a000000-0001-4a13-aa13-0000000000a3",
    q2Id: "6a000000-0001-4a14-ba14-0000000000a4",
    q3Id: "6a000000-0001-4a15-8a15-0000000000a5",
    q4Id: "6a000000-0001-4a16-9a16-0000000000a6",
    q2Crit1Id: "aa000000-0001-4a21-8a21-0000000000a1",
    q2Crit2Id: "aa000000-0001-4a22-9a22-0000000000a2",
  },

  // Scenario H — Allocated marking criteria (3 + 4 + 3 = 10 marks)
  scenarioH: {
    assessmentId: "6b000000-0002-4b11-8b11-0000000000b1",
    section1Id: "6b000000-0002-4b12-9b12-0000000000b2",
    q1Id: "6b000000-0002-4b13-ab13-0000000000b3",
    crit1Id: "ab000000-0002-4b21-8b21-0000000000b1",
    crit2Id: "ab000000-0002-4b22-9b22-0000000000b2",
    crit3Id: "ab000000-0002-4b23-ab23-0000000000b3",
  },

  // Scenario I — Descriptive marking guidance (15 marks)
  scenarioI: {
    assessmentId: "6c000000-0003-4c11-8c11-0000000000c1",
    section1Id: "6c000000-0003-4c12-9c12-0000000000c2",
    q1Id: "6c000000-0003-4c13-ac13-0000000000c3",
  },

  // Scenario J — Mathematical educational content (8 marks)
  scenarioJ: {
    assessmentId: "6d000000-0004-4d11-8d11-0000000000d1",
    section1Id: "6d000000-0004-4d12-9d12-0000000000d2",
    q1Id: "6d000000-0004-4d13-ad13-0000000000d3",
    crit1Id: "ad000000-0004-4d21-8d21-0000000000d1",
    crit2Id: "ad000000-0004-4d22-9d22-0000000000d2",
  },

  // Candidate blueprint fixtures
  candidates: {
    validId: "da000000-0001-4a01-8a01-0000000000a1",
    validSec1Id: "da000000-0001-4a02-9a02-0000000000a2",
    validSlot1Id: "da000000-0001-4a03-aa03-0000000000a3",
    validSlot2Id: "da000000-0001-4a04-ba04-0000000000a4",

    incompleteId: "db000000-0002-4b01-8b01-0000000000b1",
    incompleteSec1Id: "db000000-0002-4b02-9b02-0000000000b2",
    incompleteSec2Id: "db000000-0002-4b03-ab03-0000000000b3",
    incompleteGroup1Id: "db000000-0002-4b04-bb04-0000000000b4",
    incompleteEmptyGroupId: "db000000-0002-4b05-8b05-0000000000b5",
    incompleteSlotMissingMarksId: "db000000-0002-4b06-9b06-0000000000b6",
    incompleteSlotValidMarksId: "db000000-0002-4b07-ab07-0000000000b7",

    evidenceId: "dc000000-0003-4c01-8c01-0000000000c1",
    evidenceSec1Id: "dc000000-0003-4c02-9c02-0000000000c2",
    evidenceSec2Id: "dc000000-0003-4c03-ac03-0000000000c3",
    evidenceSlot1Id: "dc000000-0003-4c04-bc04-0000000000c4",
    evidenceSlot2Id: "dc000000-0003-4c05-8c05-0000000000c5",
    evidenceSlot3Id: "dc000000-0003-4c06-9c06-0000000000c6",
    evidenceGroupId: "dc000000-0003-4c07-ac07-0000000000c7",
    evidenceSubGroupId: "dc000000-0003-4c08-bc08-0000000000c8",
    evidenceLeaf3Id: "dc000000-0003-4c09-8c09-0000000000c9",

    unmatchedTargetId: "df000000-0009-4f99-9f99-0000000000ff",
  },

  // Standalone extra valid UUIDs for negative & boundary tests
  extra: {
    unknownTargetId: "ee000000-0000-4e00-8e00-0000000000ee",
    foreignBlueprintId: "ef000000-0000-4f00-9f00-0000000000ef",
    extraSectionId: "e1000000-0000-4e10-ae10-0000000000e1",
    extraSlotId: "e2000000-0000-4e20-be20-0000000000e2",
    extraLeafId: "e3000000-0000-4e30-8e30-0000000000e3",
    extraGroupId: "e4000000-0000-4e40-9e40-0000000000e4",
    extraCrit1Id: "e5000000-0000-4e50-ae50-0000000000e5",
    extraCrit2Id: "e6000000-0000-4e60-be60-0000000000e6",
  },
} as const;
