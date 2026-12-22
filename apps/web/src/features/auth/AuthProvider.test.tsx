import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiClientError } from "../../lib/api/errors";
import { AuthProvider, describeAuthError, useAuth } from "./index";

const user = {
  id: "1",
  email: "teacher@example.test",
  displayName: "Teacher",
  role: "educator",
  disabled: false,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
const input = { email: user.email, password: "test password", displayName: user.displayName };
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetcher.mockReset());
});
afterEach(() => vi.unstubAllGlobals());

function deferNextResponse() {
  let resolve!: (response: Response) => void;
  fetcher.mockReturnValueOnce(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  return resolve;
}

async function mountSession(response = Response.json({ user })) {
  fetcher.mockResolvedValueOnce(response);
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.status).not.toBe("loading"));
  return result;
}

it("ignores a discarded StrictMode check even if it finishes last", async () => {
  const finishFirst = deferNextResponse();
  const finishCurrent = deferNextResponse();
  const { result } = renderHook(useAuth, { wrapper: AuthProvider, reactStrictMode: true });
  expect(result.current).toMatchObject({ status: "loading", user: null, sessionError: null });
  await act(async () => finishCurrent(Response.json({ user })));
  await act(async () => finishFirst(new Response(null, { status: 401 })));
  expect(result.current).toMatchObject({ status: "authenticated", user, sessionError: null });
});

it("treats only 401 as a clean unauthenticated session check", async () => {
  const result = await mountSession(new Response(null, { status: 503 }));
  expect(result.current).toMatchObject({
    status: "unauthenticated",
    user: null,
    sessionError: { status: 503 },
  });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await act(result.current.refresh);
  expect(result.current).toMatchObject({
    status: "unauthenticated",
    user: null,
    sessionError: null,
  });
});

it.each(["login", "register"] as const)(
  "%s survives a late initial check and returns the user",
  async (action) => {
    const finishCheck = deferNextResponse();
    const { result } = renderHook(useAuth, { wrapper: AuthProvider });
    fetcher.mockResolvedValueOnce(
      Response.json({ user }, { status: action === "login" ? 200 : 201 }),
    );
    await act(async () => {
      await expect(result.current[action](input)).resolves.toEqual(user);
    });
    await act(async () => finishCheck(new Response(null, { status: 401 })));
    expect(result.current).toMatchObject({ status: "authenticated", user, sessionError: null });
  },
);

it.each(["login", "register", "logout"] as const)(
  "propagates the original %s error without losing the session",
  async (action) => {
    const result = await mountSession();
    const error = new ApiClientError({ kind: "http", status: 503, message: "Unavailable" });
    fetcher.mockRejectedValueOnce(error);
    await act(async () => {
      await expect(result.current[action](input)).rejects.toBe(error);
    });
    expect(result.current).toMatchObject({ status: "authenticated", user, sessionError: null });
  },
);

it("keeps the user on a failed refresh, replaces the role on recovery and signs out on 401", async () => {
  const result = await mountSession();
  fetcher.mockRejectedValueOnce(new TypeError("offline"));
  await act(result.current.refresh);
  expect(result.current).toMatchObject({
    status: "authenticated",
    user,
    sessionError: { kind: "network" },
  });
  const admin = { ...user, role: "admin" };
  fetcher.mockResolvedValueOnce(Response.json({ user: admin }));
  await act(result.current.refresh);
  expect(result.current).toMatchObject({
    status: "authenticated",
    user: admin,
    sessionError: null,
  });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await act(result.current.refresh);
  expect(result.current).toMatchObject({
    status: "unauthenticated",
    user: null,
    sessionError: null,
  });
});

it("applies only the latest refresh, even when the older request succeeds last", async () => {
  const result = await mountSession();
  const finishEarlier = deferNextResponse();
  const earlier = result.current.refresh();
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await act(result.current.refresh);
  await act(async () => {
    finishEarlier(Response.json({ user }));
    await earlier;
  });
  expect(result.current).toMatchObject({
    status: "unauthenticated",
    user: null,
    sessionError: null,
  });
});

it.each([200, 401])("logout (%s) invalidates pending refreshes", async (status) => {
  const result = await mountSession();
  const finish = deferNextResponse();
  const refresh = result.current.refresh();
  fetcher.mockResolvedValueOnce(Response.json({ ok: true }, { status }));
  await act(result.current.logout);
  await act(async () => {
    finish(Response.json({ user }));
    await refresh;
  });
  expect(result.current).toMatchObject({
    status: "unauthenticated",
    user: null,
    sessionError: null,
  });
});

it.each([
  ["login", 401, "Email or password is incorrect."],
  ["login", 403, "This account is disabled. Ask an administrator to restore it."],
  ["register", 409, "An account with this email already exists. Sign in instead."],
  ["register", 400, "Check the details you entered and try again."],
  ["login", 422, "Check the details you entered and try again."],
  ["login", 429, "Too many attempts. Wait a minute, then try again."],
  ["login", 409, "Something went wrong. Try again."],
  ["logout", 500, "You're still signed in. Try signing out again."],
] as const)("presents safe %s feedback for HTTP %s", (action, status, message) => {
  const error = new ApiClientError({ kind: "http", status, message: "private backend details" });
  expect(describeAuthError(error, action)).toBe(message);
});

it.each(["network", "timeout"] as const)("explains a %s failure", (kind) => {
  expect(describeAuthError(new ApiClientError({ kind, message: "private details" }), "login")).toBe(
    "PaperForge can't be reached. Check that it's running, then try again.",
  );
});
