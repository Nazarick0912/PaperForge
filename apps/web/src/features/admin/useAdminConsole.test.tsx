import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiClientError } from "../../lib/api/errors";
import { AuthProvider, useAuth } from "../auth";
import { useAdminConsole } from "./useAdminConsole";

const admin = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.test",
  displayName: "Admin",
  role: "admin",
  disabled: false,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
const counts = { courses: 3, sources: 4, assessments: 2, slideDecks: 1 };
const first = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000002",
  email: "first@example.test",
  role: "educator",
  counts,
};
const second = {
  ...first,
  id: "00000000-0000-4000-8000-000000000003",
  email: "second@example.test",
};
const rows = [first, second];
const diagnostics = {
  status: "ok",
  nodeEnv: "test",
  aiProvider: "mock",
  aiModel: null,
  aiBaseUrl: null,
  visionMode: "disabled",
  databaseSchemaVersion: 5,
  counts: { ...counts, users: 3, educators: 2, admins: 1 },
};

const session = vi.fn<() => Promise<Response>>();
const directory = vi.fn<() => Promise<Response>>();
const system = vi.fn<() => Promise<Response>>();
const mutation = vi.fn<typeof fetch>();

beforeEach(() => {
  session.mockReset().mockImplementation(async () => Response.json({ user: admin }));
  directory.mockReset().mockImplementation(async () => Response.json({ users: rows }));
  system.mockReset().mockImplementation(async () => Response.json(diagnostics));
  mutation.mockReset();
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    if (path === "/api/v1/auth/me") return session();
    if (path === "/api/v1/admin/users") return directory();
    if (path === "/api/v1/admin/diagnostics") return system();
    return mutation(path, init);
  });
});
afterEach(() => vi.unstubAllGlobals());

function AuthWrapper({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter>
      <AuthProvider>{children}</AuthProvider>
    </MemoryRouter>
  );
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function failure(status: number) {
  return new Response(null, { status });
}

async function mountConsole() {
  const { result } = renderHook(() => ({ ...useAdminConsole(), auth: useAuth() }), {
    wrapper: AuthWrapper,
  });
  await waitFor(() => {
    expect(result.current.auth.user?.id).toBe(admin.id);
    expect(result.current.users.loading).toBe(false);
    expect(result.current.diagnostics.loading).toBe(false);
  });
  return result;
}

it("loads the directory even when diagnostics fail", async () => {
  system.mockResolvedValueOnce(failure(503));
  const result = await mountConsole();
  expect(result.current.users).toEqual({ data: rows, loading: false, error: null });
  expect(result.current.diagnostics).toEqual({
    data: null,
    loading: false,
    error: expect.any(String),
  });
});

it("loads diagnostics even when the directory fails", async () => {
  directory.mockResolvedValueOnce(failure(503));
  const result = await mountConsole();
  expect(result.current.diagnostics).toEqual({ data: diagnostics, loading: false, error: null });
  expect(result.current.users).toEqual({ data: null, loading: false, error: expect.any(String) });
});

it("retains both sets of results during reloads and after failures", async () => {
  const result = await mountConsole();
  const usersRequest = deferredResponse();
  const systemRequest = deferredResponse();
  directory.mockReturnValueOnce(usersRequest.promise);
  system.mockReturnValueOnce(systemRequest.promise);
  act(() => {
    result.current.reloadUsers();
    result.current.refreshDiagnostics();
  });
  expect(result.current.users).toEqual({ data: rows, loading: true, error: null });
  expect(result.current.diagnostics).toEqual({ data: diagnostics, loading: true, error: null });
  await act(async () => {
    usersRequest.resolve(failure(500));
    systemRequest.resolve(failure(500));
  });
  expect(result.current.users).toEqual({ data: rows, loading: false, error: expect.any(String) });
  expect(result.current.diagnostics).toEqual({
    data: diagnostics,
    loading: false,
    error: expect.any(String),
  });
});

it("blocks edits and deletions of the signed-in account", async () => {
  const result = await mountConsole();
  expect(await result.current.updateUser(admin.id, { disabled: true })).toBe(false);
  expect(await result.current.deleteUser(admin.id)).toBe(false);
  expect(mutation).not.toHaveBeenCalled();
});

it("does not reload admin data after the console closes during a mutation", async () => {
  const { result, unmount } = renderHook(useAdminConsole, { wrapper: AuthWrapper });
  await waitFor(() => expect(result.current.users.data).toEqual(rows));
  const change = deferredResponse();
  mutation.mockReturnValueOnce(change.promise);
  let deletion!: Promise<boolean>;
  act(() => {
    deletion = result.current.deleteUser(first.id);
  });
  expect(mutation).toHaveBeenCalledOnce();
  unmount();
  change.resolve(Response.json({ deleted: true, id: first.id }));
  await deletion;
  expect(system).toHaveBeenCalledOnce();
});

it("locks the same row immediately, leaves other rows usable", async () => {
  const result = await mountConsole();
  const change = deferredResponse();
  mutation
    .mockReturnValueOnce(change.promise)
    .mockResolvedValueOnce(Response.json({ deleted: true, id: second.id }));
  let update!: Promise<boolean>;
  await act(async () => {
    update = result.current.updateUser(first.id, { role: "admin" });
    expect(await result.current.deleteUser(first.id)).toBe(false);
    expect(await result.current.deleteUser(second.id)).toBe(true);
  });
  expect(mutation).toHaveBeenCalledTimes(2);
  expect(result.current.pendingUserIds).toEqual(new Set([first.id]));
  expect(result.current.users.data).toEqual([first]);
  const background = deferredResponse();
  system.mockReturnValueOnce(background.promise);
  await act(async () => {
    change.resolve(
      Response.json({
        user: { ...first, role: "admin", displayName: "New name" },
      }),
    );
    expect(await update).toBe(true);
  });
  expect(result.current.users.data).toEqual([{ ...first, role: "admin", displayName: "New name" }]);
  expect(result.current.pendingUserIds.size).toBe(0);
  expect(system).toHaveBeenCalledTimes(3);
  expect(result.current.diagnostics.loading).toBe(true);
  await act(async () =>
    background.resolve(Response.json({ ...diagnostics, nodeEnv: "production" })),
  );
  expect(result.current.diagnostics.data?.nodeEnv).toBe("production");
});

it("uses fresh counts from an account update without reloading the directory", async () => {
  const result = await mountConsole();
  const updated = { ...first, disabled: true, counts: { ...counts, assessments: 9 } };
  mutation.mockResolvedValueOnce(Response.json({ user: updated }));
  await act(async () => {
    expect(await result.current.updateUser(first.id, { disabled: true })).toBe(true);
  });
  expect(result.current.users.data).toEqual([updated, second]);
  expect(directory).toHaveBeenCalledOnce();
});

it.each([200, 404])(
  "a late reload cannot resurrect a deleted account (HTTP %s)",
  async (status) => {
    const result = await mountConsole();
    const stale = deferredResponse();
    directory
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(Response.json({ users: [second] }));
    act(result.current.reloadUsers);
    mutation.mockResolvedValueOnce(Response.json({ id: first.id, deleted: true }, { status }));
    await act(async () => {
      expect(await result.current.deleteUser(first.id)).toBe(true);
    });
    await act(async () => stale.resolve(Response.json({ users: rows })));
    expect(directory).toHaveBeenCalledTimes(3);
    expect(result.current.users).toEqual({ data: [second], loading: false, error: null });
    expect(result.current.rowErrors).toEqual({});
    expect(system).toHaveBeenCalledTimes(2);
  },
);

it("restarts a missing account reload after another row changes", async () => {
  const result = await mountConsole();
  const stale = deferredResponse();
  const fresh = deferredResponse();
  const updated = { ...first, disabled: true };
  directory.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
  mutation
    .mockResolvedValueOnce(failure(404))
    .mockResolvedValueOnce(Response.json({ user: updated }));
  await act(async () => {
    expect(await result.current.updateUser(second.id, { disabled: true })).toBe(false);
    expect(await result.current.updateUser(first.id, { disabled: true })).toBe(true);
  });
  await act(async () => stale.resolve(Response.json({ users: [first] })));
  expect(result.current.users).toEqual({ data: [updated, second], loading: true, error: null });
  await act(async () => fresh.resolve(Response.json({ users: [updated] })));
  expect(result.current.users).toEqual({ data: [updated], loading: false, error: null });
});

it("reports a vanished account and reloads after an update returns 404", async () => {
  const result = await mountConsole();
  mutation.mockResolvedValueOnce(failure(404));
  directory.mockResolvedValueOnce(Response.json({ users: [second] }));
  await act(async () => {
    expect(await result.current.updateUser(first.id, { disabled: true })).toBe(false);
  });
  expect(result.current.rowErrors[first.id]).toBe("This account no longer exists.");
  expect(result.current.users.data).toEqual([second]);
  expect(system).toHaveBeenCalledTimes(1);
});

it.each([
  [409, "The account couldn't be changed right now. Try again."],
  [500, "The change wasn't saved. Try again."],
  ["network", "PaperForge can't be reached. Check that it's running, then try again."],
  ["timeout", "PaperForge can't be reached. Check that it's running, then try again."],
] as const)(
  "shows only the affected row's %s error and clears it on retry",
  async (kind, message) => {
    const result = await mountConsole();
    if (typeof kind === "number") mutation.mockResolvedValueOnce(failure(kind));
    else mutation.mockRejectedValueOnce(new ApiClientError({ kind, message: "internal" }));
    await act(async () => {
      expect(await result.current.deleteUser(first.id)).toBe(false);
    });
    expect(result.current.rowErrors).toEqual({ [first.id]: message });
    expect(result.current.users.data).toEqual(rows);
    expect(result.current.pendingUserIds.size).toBe(0);
    mutation.mockResolvedValueOnce(Response.json({ id: first.id, deleted: true }));
    await act(async () => {
      expect(await result.current.deleteUser(first.id)).toBe(true);
    });
    expect(result.current.rowErrors).toEqual({});
  },
);

it.each([401, 403])(
  "refreshes the session after HTTP %s from any admin operation",
  async (status) => {
    const result = await mountConsole();
    session.mockResolvedValueOnce(Response.json({ user: { ...admin, role: "educator" } }));
    directory.mockResolvedValueOnce(failure(status));
    await act(async () => result.current.reloadUsers());
    expect(result.current.auth.user?.role).toBe("educator");
    expect(await result.current.deleteUser(second.id)).toBe(false);
    expect(mutation).not.toHaveBeenCalled();
    system.mockResolvedValueOnce(failure(status));
    await act(async () => result.current.refreshDiagnostics());
    expect(session).toHaveBeenCalledTimes(3);
    mutation.mockResolvedValueOnce(failure(status));
    session.mockResolvedValueOnce(failure(401));
    await act(async () => {
      expect(await result.current.deleteUser(second.id)).toBe(false);
    });
    expect(result.current.auth.status).toBe("unauthenticated");
  },
);
