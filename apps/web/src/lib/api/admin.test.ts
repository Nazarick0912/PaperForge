import { afterEach, expect, it, vi } from "vitest";

import { deleteUser, getDiagnostics, listUsers, updateUser } from "./admin";

const id = "00000000-0000-4000-8000-000000000001";
const user = {
  id,
  email: "educator@example.test",
  displayName: "An Educator",
  role: "educator",
  disabled: true,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-02T00:00:00Z",
};
const counts = { courses: 1, sources: 2, assessments: 3, slideDecks: 4 };
const summary = { ...user, counts };
const diagnostics = {
  status: "ok",
  nodeEnv: "test",
  aiProvider: "mock",
  aiModel: null,
  aiBaseUrl: null,
  visionMode: "disabled",
  databaseSchemaVersion: 5,
  counts: { users: 2, educators: 1, admins: 1, ...counts },
};
const patch = { disabled: true };
const deleted = { deleted: true, id };

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    path: "/api/v1/admin/users",
    method: "GET",
    call: () => listUsers(),
    response: { users: [summary] },
    expected: [summary],
  },
  {
    path: `/api/v1/admin/users/${id}`,
    method: "PATCH",
    call: () => updateUser(id, patch),
    body: patch,
    response: { user: summary },
    expected: summary,
  },
  {
    path: `/api/v1/admin/users/${id}`,
    method: "DELETE",
    call: () => deleteUser(id),
    response: deleted,
    expected: deleted,
  },
  {
    path: "/api/v1/admin/diagnostics",
    method: "GET",
    call: () => getDiagnostics(),
    response: diagnostics,
    expected: diagnostics,
  },
])("uses $method $path and parses the response", async (entry) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(entry.response));
  vi.stubGlobal("fetch", fetcher);

  await expect(entry.call()).resolves.toStrictEqual(entry.expected);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    entry.path,
    expect.objectContaining({
      method: entry.method,
      body: JSON.stringify(entry.body),
      credentials: "same-origin",
      redirect: "error",
    }),
  );
});

it("surfaces HTTP 409 when an admin change conflicts with current state", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { error: { code: "CONFLICT", message: "Conflicting change" } },
          { status: 409 },
        ),
      ),
  );
  await expect(updateUser(id, patch)).rejects.toMatchObject({ kind: "http", status: 409 });
});

it.each([
  { ...summary, id: "00000000-0000-4000-8000-000000000002" },
  { ...summary, counts: { ...counts, courses: "one" } },
])("rejects an update for a different user or with malformed counts %#", async (updated) => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ user: updated })));
  await expect(updateUser(id, patch)).rejects.toMatchObject({ kind: "validation" });
});

it("rejects deletion confirmation for another user", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ deleted: true, id: "00000000-0000-4000-8000-000000000002" }),
      ),
  );
  await expect(deleteUser(id)).rejects.toMatchObject({ kind: "validation" });
});

it("rejects diagnostics with a missing resource count", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ...diagnostics, counts: { ...diagnostics.counts, slideDecks: undefined } }),
      ),
  );
  await expect(getDiagnostics()).rejects.toMatchObject({ kind: "validation" });
});
