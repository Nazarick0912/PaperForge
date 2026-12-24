import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import { AuthProvider } from "./AuthProvider";
import { LoginPage } from "./LoginPage";
import { RegisterPage } from "./RegisterPage";

const educator = {
  id: "00000000-0000-4000-8000-000000000001",
  displayName: "Demo Educator",
  email: "educator@example.test",
  role: "educator",
  disabled: false,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
const devAccounts = [
  {
    label: "Demo Admin",
    email: "admin@example.test",
    password: "demo-admin-password",
    role: "admin",
  },
  {
    label: educator.displayName,
    email: educator.email,
    password: "demo-educator-password",
    role: "educator",
  },
];
const from = { pathname: "/courses", search: "?sort=name", hash: "#sources" };

function Destination() {
  const { pathname, search, hash } = useLocation();
  return <h1>{pathname + search + hash}</h1>;
}

function showLogin({
  config = Response.json({ devQuickFillEnabled: false, devAccounts: [] }),
  session = Response.json({}, { status: 401 }),
  signIn = () => Promise.resolve(Response.json({ user: educator })),
}: {
  config?: Response;
  session?: Response;
  signIn?: () => Promise<Response>;
} = {}) {
  const fetcher = vi.fn<typeof fetch>((path) => {
    switch (path) {
      case "/api/v1/auth/me":
        return Promise.resolve(session);
      case "/api/v1/auth/config":
        return Promise.resolve(config);
      case "/api/v1/auth/login":
        return signIn();
      default:
        return Promise.reject(new Error(`Unexpected request ${String(path)}`));
    }
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter initialEntries={[{ pathname: "/login", state: { from } }]}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/courses" element={<Destination />} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  return fetcher;
}

async function fillManual() {
  const email = await screen.findByLabelText("Email");
  const password = screen.getByLabelText("Password");
  fireEvent.change(email, { target: { value: ` ${educator.email} ` } });
  fireEvent.change(password, { target: { value: " an exact password " } });
  return { email, password };
}

afterEach(() => vi.unstubAllGlobals());

it("trims the email, preserves the password, and returns to the requested URL once signed in", async () => {
  const fetcher = showLogin();
  await fillManual();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("heading", { name: "/courses?sort=name#sources" })).toBeVisible();
  expect(fetcher).toHaveBeenCalledWith(
    "/api/v1/auth/login",
    expect.objectContaining({
      body: JSON.stringify({ email: educator.email, password: " an exact password " }),
    }),
  );
});

it("keeps return state when switching between auth screens", async () => {
  showLogin();
  fireEvent.click(await screen.findByRole("link", { name: "Create an account" }));
  fireEvent.click(screen.getByRole("link", { name: "Sign in" }));
  await fillManual();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("heading", { name: "/courses?sort=name#sources" })).toBeVisible();
});

it("checks email syntax and the password limit without truncating either field", async () => {
  const fetcher = showLogin();
  const { email, password } = await fillManual();
  fireEvent.change(email, { target: { value: "teacher@localhost" } });
  fireEvent.change(password, { target: { value: "x".repeat(129) } });
  expect(document.title).toBe("Sign in · PaperForge");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(email).toHaveFocus();
  expect(email).toHaveAccessibleDescription("Enter a valid email address.");
  expect(password).toHaveAccessibleDescription("Use 128 characters or fewer.");
  expect(password).toHaveValue("x".repeat(129));
  expect(fetcher.mock.calls.map(([url]) => url)).not.toContain("/api/v1/auth/login");
});

it("links a server validation message to the field it names", async () => {
  const message = "Invalid email address.";
  showLogin({
    signIn: async () =>
      Response.json({ error: { code: "VALIDATION_ERROR", message } }, { status: 400 }),
  });
  const { email, password } = await fillManual();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText(message)).toBeVisible();
  expect(email).toHaveAccessibleDescription(message);
  expect(email).toHaveFocus();
  expect(password).not.toBeInvalid();
});

it.each([
  { status: 401, message: "Email or password is incorrect." },
  {
    status: 403,
    serverMessage: "Account disabled.",
    message: "This account is disabled. Ask an administrator to restore it.",
  },
  {
    status: null,
    message: "PaperForge can't be reached. Check that it's running, then try again.",
  },
])(
  "shows a useful message for a failed sign-in ($status) without losing the fields",
  async ({ status, serverMessage, message }) => {
    showLogin({
      signIn: () =>
        status === null
          ? Promise.reject(new TypeError("Failed to fetch"))
          : Promise.resolve(
              Response.json(
                serverMessage ? { error: { code: "HTTP_ERROR", message: serverMessage } } : {},
                { status },
              ),
            ),
    });
    const { email, password } = await fillManual();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(email).toHaveValue(educator.email);
    expect(password).toHaveValue(" an exact password ");
    if (status === 401) expect(password).toHaveFocus();
  },
);

it("describes empty fields, focuses the first, and blocks a second pending submit", async () => {
  let finishSignIn!: (response: Response) => void;
  const signIn = new Promise<Response>((resolve) => {
    finishSignIn = resolve;
  });
  const fetcher = showLogin({ signIn: () => signIn });
  const submit = await screen.findByRole("button", { name: "Sign in" });
  fireEvent.click(submit);
  expect(screen.getByLabelText("Email")).toHaveFocus();
  expect(screen.getByLabelText("Email")).toHaveAccessibleDescription("Enter your email.");
  expect(screen.getByLabelText("Password")).toHaveAccessibleDescription("Enter your password.");
  await fillManual();
  fireEvent.click(submit);
  expect(submit).toBeDisabled();
  fireEvent.submit(submit.closest("form")!);
  expect(fetcher.mock.calls.filter(([url]) => url === "/api/v1/auth/login")).toHaveLength(1);
  finishSignIn(Response.json({ user: educator }));
  expect(await screen.findByRole("heading", { name: "/courses?sort=name#sources" })).toBeVisible();
});

it("puts educator quick fill first and fills both fields without signing in", async () => {
  const fetcher = showLogin({ config: Response.json({ devQuickFillEnabled: true, devAccounts }) });
  expect(await screen.findByRole("heading", { name: "Development test accounts" })).toBeVisible();
  const buttons = screen.getAllByRole("button", { name: /^Fill / });
  expect(buttons[0]).toHaveAccessibleName("Fill Demo Educator");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  fireEvent.click(buttons[0]!);
  expect(screen.getByLabelText("Email")).toHaveValue(educator.email);
  expect(screen.getByLabelText("Password")).toHaveValue("demo-educator-password");
  expect(screen.getByText("Educator", { exact: true })).toBeVisible();
  expect(screen.queryByText("demo-educator-password")).not.toBeInTheDocument();
  expect(screen.queryByText("Enter your email.")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign in" })).toHaveFocus();
  expect(fetcher.mock.calls.map(([url]) => url)).not.toContain("/api/v1/auth/login");
});

it.each([
  { label: "disabled", config: () => Response.json({ devQuickFillEnabled: false, devAccounts }) },
  { label: "empty", config: () => Response.json({ devQuickFillEnabled: true, devAccounts: [] }) },
  { label: "failed", config: () => Response.json({}, { status: 503 }) },
  {
    label: "malformed",
    config: () =>
      Response.json({ devQuickFillEnabled: true, devAccounts: [{ label: "Incomplete" }] }),
  },
])("omits the quick fill section when config is $label", async ({ config }) => {
  await act(async () => {
    showLogin({ config: config() });
  });
  expect(await screen.findByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "Development test accounts" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Fill / })).not.toBeInTheDocument();
});

it("redirects a signed-in visitor without displaying the form", async () => {
  showLogin({ session: Response.json({ user: educator }) });
  expect(screen.getByRole("status")).toHaveTextContent("Checking your sign-in");
  expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "/courses?sort=name#sources" })).toBeVisible();
});
