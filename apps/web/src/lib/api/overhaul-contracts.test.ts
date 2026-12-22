import { expect, it } from "vitest";

import {
  AdminDiagnosticsSchema,
  AuthConfigSchema,
  SourceMetadataSchema,
} from "./overhaul-contracts";

it("validates each development account and keeps only contract fields", () => {
  const account = {
    label: "Demo educator",
    role: "educator",
    email: "educator@example.test",
    password: "fixture-password",
  };
  expect(
    AuthConfigSchema.safeParse({
      devQuickFillEnabled: true,
      devAccounts: [{ ...account, privateNote: "unrelated field" }],
    }),
  ).toStrictEqual({
    success: true,
    data: { devQuickFillEnabled: true, devAccounts: [account] },
  });
  expect(
    AuthConfigSchema.safeParse({
      devQuickFillEnabled: true,
      devAccounts: [{ ...account, role: "owner" }],
    }),
  ).toStrictEqual({ success: false });
});

it("requires all diagnostic counts", () => {
  expect(
    AdminDiagnosticsSchema.safeParse({
      status: "ok",
      nodeEnv: "test",
      aiProvider: "mock",
      aiModel: null,
      aiBaseUrl: null,
      visionMode: "disabled",
      databaseSchemaVersion: 5,
      counts: { users: 1, educators: 1, admins: 0, courses: 0, sources: 0, assessments: 0 },
    }),
  ).toStrictEqual({ success: false });
});

it("preserves explicit null metadata and allows metadata to be absent", () => {
  expect(SourceMetadataSchema.safeParse({ id: "source-1", courseCode: null })).toStrictEqual({
    success: true,
    data: { id: "source-1", courseCode: null },
  });
  expect(SourceMetadataSchema.safeParse({ id: "source-1", courseCode: 1 })).toStrictEqual({
    success: false,
  });
});
