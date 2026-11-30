/**
 * Deterministic synthetic RFC 4122 / RFC 9562 UUID v4 identifiers for PF-02.3 assessment fixtures.
 * Identifiers deliberately include hexadecimal letters (a-f) so case-insensitivity tests exercise real casing differences.
 */
export const ASSESSMENT_FIXTURE_IDS = {
  assessments: {
    unreferencedId: "a1000000-0000-4a00-8a00-000000000001",
    sourcedId: "a2000000-0000-4b00-9b00-000000000002",
  },
  questions: {
    ungradedId: "b1000000-0000-4c00-ac00-000000000101",
    wholeMarkId: "b2000000-0000-4d00-bd00-000000000102",
    fractionalMarkId: "b3000000-0000-4e00-8e00-000000000103",
    annotatedId: "b4000000-0000-4f00-9f00-000000000104",
    minimalGradedId: "b5000000-0000-4a10-aa10-000000000105",
  },
  hexSources: {
    docAlphaId: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
    docBetaId: "f1e2d3c4-b5a6-4c7d-9e8f-1a2b3c4d5e6f",
    segOneId: "abcdef01-2345-4678-9abc-def012345678",
    segTwoId: "fedcba98-7654-4321-ab98-76543210fedc",
  },
} as const;
