import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
} from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Toaster } from "../../components/studio";
import { clearNotices } from "../../lib/workspace/notifications";
import { AuthProvider, RequireAdmin, RequireAuth, useAuth } from "./index";

const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal("fetch", fetcher.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  act(clearNotices);
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const teacherId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";

function signedIn(role = "admin", id = teacherId) {
  return Response.json({
    user: {
      id,
      email: "teacher@example.test",
      displayName: "Teacher",
      role,
      disabled: false,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    },
  });
}

function Destination() {
  const { pathname, state } = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  return (
    <>
      <output>{JSON.stringify({ pathname, state, action })}</output>
      <button onClick={() => void navigate(-1)}>Back</button>
      <button onClick={() => void navigate(1)}>Forward</button>
    </>
  );
}

function renderGuard(
  Guard: typeof RequireAuth,
  nested = false,
  initialEntries = ["/private?mode=edit#question"],
) {
  const rendered = vi.fn();
  function Protected() {
    const { logout, refresh, user } = useAuth();
    rendered();
    return (
      <>
        <input aria-label={user?.id} />
        <button onClick={() => void refresh()}>Refresh</button>
        <button onClick={() => void logout()}>Sign out</button>
      </>
    );
  }
  render(
    <MemoryRouter initialEntries={initialEntries}>
      <AuthProvider>
        <Routes>
          {nested ? (
            <Route element={<Guard />}>
              <Route path="/private" element={<Protected />} />
            </Route>
          ) : (
            <Route
              path="/private"
              element={
                <Guard>
                  <Protected />
                </Guard>
              }
            />
          )}
          <Route path="/login" element={<Destination />} />
          <Route
            path="/"
            element={
              <>
                <Destination />
                <Toaster />
              </>
            }
          />
          <Route
            path="/previous"
            element={
              <RequireAuth>
                <Destination />
                <Toaster />
              </RequireAuth>
            }
          />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Checking your sign-in…");
  expect(rendered).not.toHaveBeenCalled();
  return rendered;
}

async function expectDestination(pathname: string, state: unknown) {
  const output = await screen.findByText(/"pathname"/);
  expect(JSON.parse(output.textContent!)).toEqual({ pathname, state, action: "REPLACE" });
}

for (const Guard of [RequireAuth, RequireAdmin]) {
  it(`${Guard.name} redirects guests with only the original path`, async () => {
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const rendered = renderGuard(Guard);
    await expectDestination("/login", {
      from: { pathname: "/private", search: "?mode=edit", hash: "#question" },
    });
    expect(rendered).not.toHaveBeenCalled();
  });

  it(`${Guard.name} offers Retry on failure and renders the outlet on recovery`, async () => {
    fetcher.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(signedIn());
    const rendered = renderGuard(Guard, true);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(rendered).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Sign out" })).toBeVisible();
  });

  it(`${Guard.name} discards the return path after signing out`, async () => {
    fetcher.mockResolvedValueOnce(signedIn()).mockResolvedValueOnce(Response.json({ ok: true }));
    renderGuard(Guard);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await expectDestination("/login", null);
  });
}

it("checks once on tab activation, retaining drafts only for the same user", async () => {
  const check = deferredResponse();
  fetcher.mockResolvedValueOnce(signedIn()).mockReturnValueOnce(check.promise);
  renderGuard(RequireAuth, true);
  const draft = await screen.findByLabelText(teacherId);
  fireEvent.change(draft, { target: { value: "private" } });
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(draft).toBeVisible();
  await act(async () => check.resolve(signedIn("educator")));
  expect(screen.getByLabelText(teacherId)).toBe(draft);
  expect(draft).toHaveValue("private");
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockResolvedValueOnce(signedIn("educator", otherId));
  window.dispatchEvent(new Event("focus"));
  expect(await screen.findByLabelText(otherId)).toHaveValue("");
  expect(draft).not.toBeInTheDocument();
});

it("discards the return path when a refresh gets 401 during logout", async () => {
  const logout = deferredResponse();
  fetcher
    .mockResolvedValueOnce(signedIn())
    .mockReturnValueOnce(logout.promise)
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  renderGuard(RequireAdmin);
  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await expectDestination("/login", null);
  await act(async () => logout.resolve(Response.json({ ok: true })));
});

it("discards the old return path on Back after sign-out and a 401 on activation", async () => {
  fetcher
    .mockResolvedValueOnce(signedIn())
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  renderGuard(RequireAuth, false, [
    "/private?course=previous#draft",
    "/private?mode=edit#question",
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
  await expectDestination("/login", null);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await expectDestination("/login", null);
});

it("lets an educator through RequireAuth", async () => {
  fetcher.mockResolvedValueOnce(signedIn("educator"));
  renderGuard(RequireAuth);
  expect(await screen.findByRole("button", { name: "Sign out" })).toBeVisible();
});

it("redirects an educator home, explains the denial once, and replaces the forbidden history entry", async () => {
  fetcher.mockResolvedValueOnce(signedIn("educator"));
  const rendered = renderGuard(RequireAdmin, true, ["/previous", "/private"]);
  await expectDestination("/", null);
  const message = "You need an admin account to open that page.";
  expect(screen.getAllByText(message)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByText(/"pathname"/)).toHaveTextContent("/previous");
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Forward" }));
  expect(screen.getByText(/"pathname"/)).toHaveTextContent('"pathname":"/"');
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  expect(rendered).not.toHaveBeenCalled();
});
