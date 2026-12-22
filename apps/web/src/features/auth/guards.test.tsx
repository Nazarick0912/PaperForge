import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AuthProvider, RequireAdmin, RequireAuth, useAuth } from "./index";

const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal("fetch", fetcher.mockReset());
});
afterEach(() => vi.unstubAllGlobals());

function signedIn(role = "admin") {
  return Response.json({
    user: {
      id: "teacher",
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
  return <output>{JSON.stringify({ pathname, state, action })}</output>;
}

function renderGuard(Guard: typeof RequireAuth, nested = false) {
  const rendered = vi.fn();
  function Protected() {
    const { logout } = useAuth();
    rendered();
    return <button onClick={() => void logout()}>Sign out</button>;
  }
  render(
    <AuthProvider>
      <MemoryRouter initialEntries={["/private?mode=edit#question"]}>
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
          <Route path="/" element={<Destination />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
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

it("lets an educator through RequireAuth", async () => {
  fetcher.mockResolvedValueOnce(signedIn("educator"));
  renderGuard(RequireAuth);
  expect(await screen.findByRole("button", { name: "Sign out" })).toBeVisible();
});

it("redirects an educator home without ever rendering the admin screen", async () => {
  fetcher.mockResolvedValueOnce(signedIn("educator"));
  const rendered = renderGuard(RequireAdmin, true);
  await expectDestination("/", null);
  expect(rendered).not.toHaveBeenCalled();
});
