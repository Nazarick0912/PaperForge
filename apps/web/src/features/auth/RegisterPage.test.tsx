import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import { AuthProvider } from "./AuthProvider";
import { RegisterPage } from "./RegisterPage";

const registration = {
  email: "new@example.test",
  displayName: "New Educator",
  password: " eight or more ",
};
const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email: registration.email,
  displayName: registration.displayName,
  role: "educator",
  disabled: false,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};

function showRegister(status = 201) {
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (url === "/api/v1/auth/me") return Response.json({}, { status: 401 });
    if (url === "/api/v1/auth/register") return Response.json({ user }, { status });
    throw new Error(`Unexpected request ${String(url)}`);
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter
      initialEntries={[{ pathname: "/register", state: { from: { pathname: "/exam" } } }]}
    >
      <AuthProvider>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/exam" element={<h1>Exams</h1>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  return fetcher;
}

async function enterDetails(passwordValue = registration.password) {
  const name = await screen.findByLabelText("Name");
  const email = screen.getByLabelText("Email");
  const password = screen.getByLabelText("Password");
  fireEvent.change(name, { target: { value: " New Educator " } });
  fireEvent.change(email, { target: { value: " new@example.test " } });
  fireEvent.change(password, { target: { value: passwordValue } });
  return { email, password };
}

afterEach(() => vi.unstubAllGlobals());

it("requires eight password characters before sending a registration request", async () => {
  const fetcher = showRegister();
  const { password } = await enterDetails("short");
  expect(screen.getByText("New accounts start as educator accounts.")).toBeVisible();
  expect(screen.queryByLabelText("Role")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(password).toHaveFocus();
  expect(password).toBeInvalid();
  expect(password).toHaveAccessibleDescription("Use at least 8 characters.");
  expect(fetcher.mock.calls.map(([url]) => url)).not.toContain("/api/v1/auth/register");
});

it("shows the shared maximum lengths beside all fields and focuses the first error", async () => {
  const fetcher = showRegister();
  const { email, password } = await enterDetails("x".repeat(129));
  const name = screen.getByLabelText("Name");
  const longEmail = `${"x".repeat(245)}@example.test`;
  fireEvent.change(name, { target: { value: "x".repeat(81) } });
  fireEvent.change(email, { target: { value: longEmail } });
  expect(password).toHaveAccessibleDescription("Use 8 to 128 characters.");
  expect(document.title).toBe("Create your account · PaperForge");
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));

  expect(name).toHaveFocus();
  expect(name).toHaveValue("x".repeat(81));
  expect(name).toHaveAccessibleDescription("Use 80 characters or fewer.");
  expect(email).toHaveValue(longEmail);
  expect(email).toHaveAccessibleDescription("Use 254 characters or fewer.");
  expect(password).toHaveValue("x".repeat(129));
  expect(password).toHaveAccessibleDescription("Use 128 characters or fewer.");
  expect(fetcher.mock.calls.map(([url]) => url)).not.toContain("/api/v1/auth/register");
});

it("sends exactly the registration fields and redirects on success", async () => {
  const fetcher = showRegister();
  const { password } = await enterDetails();
  const toggle = screen.getByRole("button", { name: "Show password" });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(password).toHaveAttribute("type", "text");
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByRole("heading", { name: "Exams" })).toBeVisible();
  const request = fetcher.mock.calls.find(([url]) => url === "/api/v1/auth/register");
  expect(JSON.parse(String(request?.[1]?.body))).toStrictEqual(registration);
});

it("focuses the email and attaches the duplicate account message to it", async () => {
  showRegister(409);
  const { email } = await enterDetails();
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  const message = "An account with this email already exists. Sign in instead.";
  expect(await screen.findByText(message)).toBeVisible();
  expect(email).toHaveAccessibleDescription(message);
  expect(email).toBeInvalid();
  expect(email).toHaveFocus();
});
