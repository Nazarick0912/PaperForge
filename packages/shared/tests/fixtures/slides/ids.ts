/**
 * Deterministic synthetic RFC 4122 / RFC 9562 UUID v4 identifiers for PF-02.6 slide fixtures.
 * Every identifier contains hexadecimal letters (a-f) so case-insensitivity tests exercise
 * genuine textual casing differences. Outline-owned IDs and deck-owned IDs are strictly disjoint.
 */
export const SLIDE_FIXTURE_IDS = {
  // Scenario A — Minimal educational presentation (1 section, 2 slides)
  scenarioA: {
    deckId: "da100000-000a-4a01-8a01-0000000000a1",
    sec1Id: "da100000-000a-4a11-9a11-0000000000a1",
    s1Id: "da100000-000a-4a21-aa21-0000000000a1",
    s2Id: "da100000-000a-4a22-ba22-0000000000a2",
  },

  // Scenario B — Multi-section outline (3 sections, 5 planned slides -> 9 owned IDs)
  scenarioB: {
    outlineId: "db200000-000b-4b01-8b01-0000000000b1",
    sec1Id: "db200000-000b-4b11-9b11-0000000000b1",
    sec1Slide1Id: "db200000-000b-4b21-ab21-0000000000b1",
    sec1Slide2Id: "db200000-000b-4b22-bb22-0000000000b2",
    sec2Id: "db200000-000b-4b12-9b12-0000000000b2",
    sec2Slide1Id: "db200000-000b-4b23-ab23-0000000000b3",
    sec2Slide2Id: "db200000-000b-4b24-bb24-0000000000b4",
    sec3Id: "db200000-000b-4b13-9b13-0000000000b3",
    sec3Slide1Id: "db200000-000b-4b25-ab25-0000000000b5",
  },

  // Scenario C — Conforming generated deck mapped 1:1 to Scenario B (independent UUIDs)
  scenarioC: {
    deckId: "dc300000-000c-4c01-8c01-0000000000c1",
    sec1Id: "dc300000-000c-4c11-9c11-0000000000c1",
    sec1Slide1Id: "dc300000-000c-4c21-ac21-0000000000c1",
    sec1Slide2Id: "dc300000-000c-4c22-bc22-0000000000c2",
    sec2Id: "dc300000-000c-4c12-9c12-0000000000c2",
    sec2Slide1Id: "dc300000-000c-4c23-ac23-0000000000c3",
    sec2Slide2Id: "dc300000-000c-4c24-bc24-0000000000c4",
    sec3Id: "dc300000-000c-4c13-9c13-0000000000c3",
    sec3Slide1Id: "dc300000-000c-4c25-ac25-0000000000c5",
  },

  // Scenario D — Standalone titleAndContent slide
  scenarioD: {
    slideId: "dd400000-000d-4d21-8d21-0000000000d1",
  },

  // Scenario F — Themes, multiline notes, and all four layouts (2 sections, 4 slides)
  scenarioF: {
    deckId: "df600000-000f-4f01-8f01-0000000000f1",
    sec1Id: "df600000-000f-4f11-9f11-0000000000f1",
    s1TitleId: "df600000-000f-4f21-af21-0000000000f1",
    s2ContentId: "df600000-000f-4f22-bf22-0000000000f2",
    sec2Id: "df600000-000f-4f12-9f12-0000000000f2",
    s3DividerId: "df600000-000f-4f23-af23-0000000000f3",
    s4TwoColId: "df600000-000f-4f24-bf24-0000000000f4",
  },

  // Scenario G — Source references resolving against PF-02.2 SourceDocument fixtures
  scenarioG: {
    deckId: "de700000-000e-4e01-8e01-0000000000e1",
    sec1Id: "de700000-000e-4e11-9e11-0000000000e1",
    s1Id: "de700000-000e-4e21-ae21-0000000000e1",
    s2Id: "de700000-000e-4e22-be22-0000000000e2",
  },

  // Scenario H — Added unassociated slide for intentional editing
  scenarioH: {
    addedSlideId: "da800000-000a-4a81-8a81-0000000000a8",
  },

  // Scenario L — Preview/export compatibility deck (1 section, 2 slides)
  scenarioL: {
    deckId: "db900000-000b-4b01-8b01-0000000000b9",
    sec1Id: "db900000-000b-4b11-9b11-0000000000b9",
    s1Id: "db900000-000b-4b21-ab21-0000000000b9",
    s2Id: "db900000-000b-4b22-bb22-0000000000b9",
  },

  // Extra synthetic UUIDs for negative & boundary tests
  extra: {
    unknownId: "ef990000-000f-4f99-8f99-0000000000ff",
    extraSlide1Id: "ef990000-000f-4f91-9f91-0000000000f1",
    extraSlide2Id: "ef990000-000f-4f92-af92-0000000000f2",
    extraSectionId: "ef990000-000f-4f93-bf93-0000000000f3",
    extraOutlineId: "ef990000-000f-4f94-8f94-0000000000f4",
    extraOutlineSecId: "ef990000-000f-4f95-9f95-0000000000f5",
    extraOutlineSlideId: "ef990000-000f-4f96-af96-0000000000f6",
  },
} as const;
