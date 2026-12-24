import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiClientError } from "../../lib/api/errors";
import { AuthProvider, describeAuthError, useAuth } from "./index";

const user = {
  id: "00000000-0000-4000-8000-000000000001",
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

function AuthWrapper({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter>
      <AuthProvider>{children}</AuthProvider>
    </MemoryRouter>
  );
}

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
  const { result } = renderHook(useAuth, { wrapper: AuthWrapper });
  await waitFor(() => expect(result.current.status).not.toBe("loading"));
  return result;
}

it("ignores a discarded StrictMode check even if it finishes last", async () => {
  const finishFirst = deferNextResponse();
  const finishCurrent = deferNextResponse();
  const { result } = renderHook(useAuth, { wrapper: AuthWrapper, reactStrictMode: true });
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
    const { result } = renderHook(useAuth, { wrapper: AuthWrapper });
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

it.each([
  ["login", "register"],
  ["register", "login"],
  ["login", "logout"],
] as const)("rechecks the cookie when a late %s follows %s", async (earlier, later) => {
  const result = await mountSession();
  const finishEarlier = deferNextResponse();
  const pending = result.current[earlier](input);
  const latest =
    later === "logout" ? null : { ...user, id: "00000000-0000-4000-8000-000000000002" };
  fetcher.mockResolvedValueOnce(Response.json(latest ? { user: latest } : { ok: true }));
  await act(async () => {
    await result.current[later](input);
  });
  const finishCheck = deferNextResponse();
  await act(async () => {
    finishEarlier(Response.json({ user }));
    await pending;
  });
  expect(result.current.user).toEqual(latest);
  expect(fetcher).toHaveBeenLastCalledWith("/api/v1/auth/me", expect.anything());
  const cookieUser = { ...user, id: "00000000-0000-4000-8000-000000000003" };
  await act(async () => finishCheck(Response.json({ user: cookieUser })));
  expect(result.current.user).toEqual(cookieUser);
});

it("waits for a newer sign-in before reconciling a superseded response", async () => {
  const result = await mountSession();
  const finishFirst = deferNextResponse();
  const finishLatest = deferNextResponse();
  const first = result.current.login(input);
  const latest = result.current.register(input);
  await act(async () => {
    finishFirst(Response.json({ user: { ...user, id: "00000000-0000-4000-8000-000000000004" } }));
    await first;
  });
  expect(result.current.user).toEqual(user);
  const registered = { ...user, id: "00000000-0000-4000-8000-000000000005" };
  fetcher.mockResolvedValueOnce(Response.json({ user: registered }));
  await act(async () => {
    finishLatest(Response.json({ user: registered }));
    await latest;
  });
  expect(fetcher).toHaveBeenLastCalledWith("/api/v1/auth/me", expect.anything());
  expect(result.current.user).toEqual(registered);
});

it.each(["login", "register", "logout"] as const)(
  "rechecks the session after tab activation during %s",
  async (action) => {
    const result = await mountSession();
    const finish = deferNextResponse();
    const pending = result.current[action](input);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(fetcher).toHaveBeenCalledTimes(2);
    const otherUser = { ...user, id: "00000000-0000-4000-8000-000000000006" };
    fetcher.mockResolvedValueOnce(Response.json({ user: otherUser }));
    await act(async () => {
      finish(Response.json(action === "logout" ? { ok: true } : { user }));
      await pending;
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.user).toEqual(otherUser);
  },
);

it("rechecks after a failed logout when a scheduled activation check had to wait", async () => {
  const result = await mountSession();
  const finishLogout = deferNextResponse();
  window.dispatchEvent(new Event("focus"));
  const logout = result.current.logout();
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  expect(fetcher).toHaveBeenCalledTimes(2);
  const otherUser = { ...user, id: "00000000-0000-4000-8000-000000000006" };
  fetcher.mockResolvedValueOnce(Response.json({ user: otherUser }));
  await act(async () => {
    finishLogout(new Response(null, { status: 503 }));
    await expect(logout).rejects.toMatchObject({ status: 503 });
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(result.current.user).toEqual(otherUser);
});

it("ignores a focus response that arrives while a newer login is pending", async () => {
  const result = await mountSession(new Response(null, { status: 401 }));
  const finishCheck = deferNextResponse();
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  const finishLogin = deferNextResponse();
  const login = result.current.login(input);
  await act(async () =>
    finishCheck(Response.json({ user: { ...user, id: "00000000-0000-4000-8000-000000000006" } })),
  );
  expect(result.current.user).toBeNull();
  await act(async () => {
    finishLogin(Response.json({ user }));
    await login;
  });
  expect(result.current.user).toEqual(user);
});

it("keeps the session on a failed visibility check and skips hidden tabs", async () => {
  const result = await mountSession();
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  visibility.mockRestore();
  expect(fetcher).toHaveBeenCalledOnce();
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() => expect(result.current.sessionError?.status).toBe(503));
  expect(result.current.user).toEqual(user);
});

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
    explicitLogout: false,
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
  ["login", 403, "Something went wrong. Try again."],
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

it.each([
  ["login", "Use the configured PaperForge loopback address."],
  ["register", "Use the configured PaperForge loopback address."],
  ["register", "Use a same-origin request."],
] as const)(
  "points to the right address on %s when the server responds with %s",
  (action, message) => {
    const error = new ApiClientError({
      kind: "http",
      status: 403,
      message,
    });
    expect(describeAuthError(error, action)).toBe(
      "PaperForge can't be used from this address. Open http://127.0.0.1:3000 instead.",
    );
  },
);
