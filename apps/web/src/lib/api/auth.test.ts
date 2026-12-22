import { afterEach, expect, it, vi } from "vitest";

import { getAuthConfig, getCurrentUser, login, logout, registerAccount } from "./auth";

const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "educator@example.test",
  displayName: "An Educator",
  role: "educator",
  disabled: false,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
const credentials = { email: user.email, password: "fixture-password" };
const registration = { ...credentials, displayName: user.displayName };
const devAccount = {
  label: "Demo educator",
  role: "educator",
  email: user.email,
  password: credentials.password,
};
const config = { devQuickFillEnabled: true, devAccounts: [devAccount] };

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    path: "/api/v1/auth/config",
    method: "GET",
    call: () => getAuthConfig(),
    response: config,
    expected: config,
  },
  {
    path: "/api/v1/auth/register",
    method: "POST",
    call: () => {
      const input = { ...registration, role: "admin" };
      return registerAccount(input);
    },
    body: registration,
    status: 201,
    response: { user },
    expected: user,
  },
  {
    path: "/api/v1/auth/login",
    method: "POST",
    call: () => login(credentials),
    body: credentials,
    response: { user },
    expected: user,
  },
  {
    path: "/api/v1/auth/logout",
    method: "POST",
    call: () => logout(),
    response: { ok: true },
    expected: { ok: true },
  },
  {
    path: "/api/v1/auth/me",
    method: "GET",
    call: () => getCurrentUser(),
    response: { user },
    expected: user,
  },
])("uses $method $path and parses the response", async (entry) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(entry.response, {
      status: entry.status ?? 200,
    }),
  );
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

it("surfaces a 401 even when the backend sends an unknown error code", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { error: { code: "UNAUTHENTICATED", message: "No session" } },
          { status: 401 },
        ),
      ),
  );
  await expect(getCurrentUser()).rejects.toMatchObject({ kind: "http", status: 401 });
});

it.each([{ role: "owner" }, { privateNote: "unexpected field" }])(
  "rejects a development account with an invalid role or unknown field %#",
  async (fields) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ ...config, devAccounts: [{ ...devAccount, ...fields }] }),
        ),
    );
    await expect(getAuthConfig()).rejects.toMatchObject({ kind: "validation" });
  },
);

it("rejects an auth response that includes a password hash", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ user: { ...user, passwordHash: "unexpected field" } })),
  );
  await expect(getCurrentUser()).rejects.toMatchObject({ kind: "validation" });
});

it("forwards caller cancellation to the network request", async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation((_path, init) => {
    return new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const controller = new AbortController();
  const request = getCurrentUser(controller.signal);
  const reason = new Error("Navigated away");
  controller.abort(reason);

  await expect(request).rejects.toMatchObject({ kind: "aborted", cause: reason });
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});
