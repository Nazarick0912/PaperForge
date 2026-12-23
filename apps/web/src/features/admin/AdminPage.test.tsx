import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import type { AdminDiagnostics, AdminUserSummary, AdminUserUpdate } from "@paperforge/shared";
import { AuthProvider, RequireAdmin } from "../auth";
import { AdminPage } from "./AdminPage";

const admin: AdminUserSummary = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.test",
  displayName: "Mira Tan",
  role: "admin",
  disabled: false,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  counts: { courses: 0, sources: 0, assessments: 0, slideDecks: 0 },
};
const educator: AdminUserSummary = {
  ...admin,
  id: "00000000-0000-4000-8000-000000000002",
  displayName: "Azra Lee",
  email: "azra@example.test",
  role: "educator",
  counts: { courses: 2, sources: 5, assessments: 3, slideDecks: 1 },
};
const diagnostics: AdminDiagnostics = {
  status: "ok",
  nodeEnv: "test",
  aiProvider: "mock",
  aiModel: null,
  aiBaseUrl: "https://models.example.test/v1",
  visionMode: "disabled",
  databaseSchemaVersion: 5,
  counts: {
    users: 2,
    educators: 1,
    admins: 1,
    courses: 2,
    sources: 5,
    assessments: 3,
    slideDecks: 1,
  },
};

function showAdmin({
  session = admin,
  loadUsers = () => Response.json({ users: [admin, educator] }),
  loadDiagnostics = () => Response.json(diagnostics),
  updateStatus = 200,
  removeConflict,
}: {
  session?: AdminUserSummary;
  loadUsers?: () => Response;
  loadDiagnostics?: () => Response;
  updateStatus?: number;
  removeConflict?: string;
} = {}) {
  const fetcher = vi.fn<typeof fetch>(async (url, options) => {
    if (url === "/api/v1/auth/me") {
      const { counts: _counts, ...user } = session;
      return Response.json({ user });
    }
    if (url === "/api/v1/admin/users") return loadUsers();
    if (url === "/api/v1/admin/diagnostics") return loadDiagnostics();
    if (url === `/api/v1/admin/users/${educator.id}` && options?.method === "PATCH") {
      const patch = JSON.parse(String(options.body)) as AdminUserUpdate;
      return Response.json({ user: { ...educator, ...patch } }, { status: updateStatus });
    }
    if (url === `/api/v1/admin/users/${educator.id}` && options?.method === "DELETE") {
      if (removeConflict)
        return Response.json(
          { error: { code: "HTTP_ERROR", message: removeConflict } },
          { status: 409 },
        );
      return Response.json({ deleted: true, id: educator.id });
    }
    throw new Error(`Unexpected request ${String(url)}`);
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter initialEntries={["/admin"]}>
      <AuthProvider>
        <Routes>
          <Route
            path="/admin"
            element={
              <RequireAdmin>
                <AdminPage />
              </RequireAdmin>
            }
          />
          <Route path="/" element={<h1>Educator workspace</h1>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  return fetcher;
}

function educatorRow() {
  return screen.findByRole("row", { name: /^Azra Lee azra@example\.test/ });
}

afterEach(() => vi.unstubAllGlobals());

it("shows diagnostics, including an unset model, and refreshes the values", async () => {
  const loadDiagnostics = vi
    .fn()
    .mockImplementationOnce(() => Response.json(diagnostics))
    .mockImplementation(() => Response.json({ ...diagnostics, aiModel: "local-model" }));
  showAdmin({ loadDiagnostics });
  expect(await screen.findByText("Not set")).toBeVisible();
  expect(screen.getByText("mock")).toBeVisible();
  expect(screen.getByText("https://models.example.test/v1")).toBeVisible();
  expect(screen.getByText("Database schema version").nextElementSibling).toHaveTextContent("5");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("local-model")).toBeVisible();
  expect(loadDiagnostics).toHaveBeenCalledTimes(2);
});

it.each([
  { action: "Make Azra Lee an admin", patch: { role: "admin" }, result: "Admin" },
  { action: "Disable Azra Lee", patch: { disabled: true }, result: "Disabled" },
])(
  "updates another account with the expected patch for $action",
  async ({ action, patch, result }) => {
    const fetcher = showAdmin();
    const row = within(await educatorRow());
    fireEvent.click(row.getByRole("button", { name: action }));
    expect(await row.findByText(result, { exact: true })).toBeVisible();
    expect(row.getByText("2 courses, 5 sources, 3 assessments, 1 slide deck")).toBeVisible();
    expect(fetcher).toHaveBeenCalledWith(
      `/api/v1/admin/users/${educator.id}`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    );
  },
);

it("disables all actions on the signed-in user's row and explains why", async () => {
  showAdmin();
  const row = within(await screen.findByRole("row", { name: /Mira Tan/ }));
  expect(row.getByText("You")).toBeVisible();
  expect(row.getByText("None yet")).toBeVisible();
  expect(row.getAllByRole("button")).toHaveLength(3);
  for (const button of row.getAllByRole("button")) {
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("You can't change your own account here.");
  }
});

it("requires confirmation, restores focus on Escape and Cancel, and focuses the heading after deletion", async () => {
  const fetcher = showAdmin();
  const row = within(await educatorRow());
  const deleteButton = () => row.getByRole("button", { name: "Delete Azra Lee" });
  fireEvent.click(deleteButton());
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(cancel).toHaveFocus();
  expect(
    screen.getByText(/This account has 2 courses, 5 sources, 3 assessments, 1 slide deck/),
  ).toBeVisible();
  fireEvent.keyDown(cancel, { key: "Escape" });
  expect(deleteButton()).toHaveFocus();
  fireEvent.click(deleteButton());
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(deleteButton()).toHaveFocus();
  expect(fetcher.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
  fireEvent.click(deleteButton());
  fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
  await waitFor(() =>
    expect(screen.queryByRole("row", { name: /Azra Lee/ })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("heading", { name: "Users and roles" })).toHaveFocus();
  expect(fetcher).toHaveBeenCalledWith(
    `/api/v1/admin/users/${educator.id}`,
    expect.objectContaining({ method: "DELETE" }),
  );
});

it("shows the server's conflict reason below the row and keeps the account", async () => {
  const message =
    "PaperForge is processing a document or running an authoring operation. Wait for it to finish, then try again.";
  showAdmin({ removeConflict: message });
  fireEvent.click(within(await educatorRow()).getByRole("button", { name: "Delete Azra Lee" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(await educatorRow()).toBeVisible();
});

it("lets the directory recover when the first user request fails while diagnostics remain usable", async () => {
  const loadUsers = vi
    .fn()
    .mockImplementationOnce(() => Response.json({}, { status: 500 }))
    .mockImplementation(() => Response.json({ users: [admin, educator] }));
  showAdmin({ loadUsers });
  expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load accounts");
  expect(await screen.findByText("mock")).toBeVisible();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry users" }));
  expect(await educatorRow()).toBeVisible();
});

it("keeps the last diagnostics visible after refresh fails and the user actions usable", async () => {
  const loadDiagnostics = vi
    .fn()
    .mockImplementationOnce(() => Response.json(diagnostics))
    .mockImplementation(() => Response.json({}, { status: 500 }));
  showAdmin({ loadDiagnostics });
  expect(await screen.findByText("mock")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Showing the last loaded diagnostics.",
  );
  expect(screen.getByText("mock")).toBeVisible();
  expect(
    within(await educatorRow()).getByRole("button", { name: "Disable Azra Lee" }),
  ).toBeEnabled();
});

it("keeps the directory visible after a failed reload and allows retry", async () => {
  const list = () => Response.json({ users: [admin, educator] });
  const loadUsers = vi
    .fn()
    .mockImplementationOnce(list)
    .mockImplementationOnce(() => Response.json({}, { status: 500 }))
    .mockImplementation(list);
  showAdmin({ loadUsers, updateStatus: 404 });
  fireEvent.click(within(await educatorRow()).getByRole("button", { name: "Disable Azra Lee" }));
  expect(await screen.findByText(/Showing the last loaded users/)).toBeVisible();
  expect(await educatorRow()).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry users" }));
  await waitFor(() =>
    expect(screen.queryByText(/Showing the last loaded users/)).not.toBeInTheDocument(),
  );
  expect(loadUsers).toHaveBeenCalledTimes(3);
});

it("never mounts the admin console for an educator", async () => {
  const fetcher = showAdmin({ session: educator });
  expect(await screen.findByRole("heading", { name: "Educator workspace" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Admin" })).not.toBeInTheDocument();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/auth/me"]);
});
