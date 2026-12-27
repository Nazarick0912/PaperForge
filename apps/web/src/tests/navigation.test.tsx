import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../app/App";
import { documentResponse } from "./document-response";
import { listCourses } from "../lib/api/courses";
import { setWorkspaceUser } from "../lib/workspace";
import { clearNotices } from "../lib/workspace/notifications";

const id = crypto.randomUUID();
const user = {
  id: crypto.randomUUID(),
  email: "lee@example.test",
  displayName: "Lee Tan",
  role: "educator",
  disabled: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
const text = {
  blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Describe the result." }] }],
};
const question = {
  id: crypto.randomUUID(),
  prompt: text,
  marksHundredths: 100,
  sourceReferences: [],
};
const docs = {
  quiz: {
    id,
    kind: "quiz",
    title: "Test",
    sourceReferences: [],
    questions: [{ ...question, kind: "trueFalse", correctAnswer: true, explanation: text }],
  },
  exam: {
    id,
    kind: "exam",
    title: "Exam",
    sourceReferences: [],
    sections: [
      {
        id: crypto.randomUUID(),
        title: "Part A",
        answeringPolicy: { mode: "all" },
        items: [
          {
            ...question,
            kind: "question",
            marking: { mode: "descriptive", modelAnswer: text, guidance: text },
          },
        ],
      },
    ],
  },
};
let kind: keyof typeof docs | undefined;
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  kind = undefined;
  setWorkspaceUser(null);
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (url) => {
      switch (url) {
        case "/api/v1/auth/me":
          return Response.json({ user });
        case "/api/v1/health":
          return Response.json({ data: { status: "ok" } });
        case "/api/v1/assessments/" + id:
          if (kind) return documentResponse(docs[kind]);
          break;
        case "/api/v1/courses":
          return Response.json({ courses: [] });
        case "/api/v1/assessments":
          return Response.json([]);
        case "/api/v1/slides":
          return Response.json({ decks: [] });
        case "/api/v1/sources":
          return Response.json({ sources: [] });
      }
      return Response.json(
        { error: { code: "NOT_FOUND", message: "Not found." } },
        { status: 404 },
      );
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  act(clearNotices);
});
function Location() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.state?.from?.pathname}
    </output>
  );
}
function open(url = "/") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Location />
      <App />
    </MemoryRouter>,
  );
}
it("shows five destinations, account, health and the New menu", async () => {
  open();
  const nav = await screen.findByRole("navigation", { name: "Main" });
  await waitFor(() => expect(document.title).toBe("Dashboard \u00b7 PaperForge"));
  const home = screen.getByRole("link", { name: "PaperForge" });
  expect(home.querySelector("img")).toHaveAttribute("src", "/PaperForge_favicon.png");
  expect(
    within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/", "/sources", "/exams", "/quizzes", "/slides"]);
  const status = await screen.findByTitle("Service: Connected");
  const account = screen.getByRole("button", { name: /Account for Lee/ });
  const policies = screen.getByRole("navigation", { name: "PaperForge policies" });
  expect(status).toHaveAttribute("role", "status");
  expect(status).toHaveTextContent("Service: Connected");
  expect(account.parentElement).toContainElement(status);
  expect(account.compareDocumentPosition(status)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(status.compareDocumentPosition(policies)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(account);
  expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "New" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Exam" }));
  await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/exams/new"));
  expect(await screen.findByRole("heading", { name: "New exam" })).toBeVisible();
  await waitFor(() => expect(document.title).toBe("New exam \u00b7 PaperForge"));
});
it("opens the account menu from the service status without renaming the button", async () => {
  open();
  const status = await screen.findByTitle("Service: Connected");
  const account = screen.getByRole("button", { name: "Account for Lee Tan (lee@example.test)" });
  fireEvent.click(status);
  expect(account).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(status);
  expect(account).toHaveAttribute("aria-expanded", "false");
});
it.each([
  ["Terms of Use", "/terms"],
  ["Privacy Policy", "/privacy"],
])("opens %s from the sidebar and returns to the dashboard", async (name, path) => {
  open();
  const links = await screen.findByRole("navigation", { name: "PaperForge policies" });
  const link = within(links).getByRole("link", { name });
  expect(link).toHaveAttribute("href", path);
  fireEvent.click(link);
  expect(await screen.findByRole("heading", { level: 1, name })).toBeVisible();
  await waitFor(() => expect(document.title).toBe(name + " · PaperForge"));
  expect(screen.queryByText("Draft for project team review")).not.toBeInTheDocument();
  expect(screen.getByText("24 December 2026")).toHaveAttribute("datetime", "2026-12-24");
  fireEvent.click(screen.getByRole("link", { name: "Back to dashboard" }));
  expect(await screen.findByRole("navigation", { name: "Main" })).toBeVisible();
});

it.each(["Terms of Use", "Privacy Policy"])(
  "opens %s from the studio account menu",
  async (name) => {
    open("/exams/new");
    const account = await screen.findByRole("button", { name: /Account for Lee/ });
    const panel = document.getElementById(account.getAttribute("aria-controls")!)!;
    expect(panel).not.toBeVisible();
    fireEvent.click(account);
    const policies = within(panel).getByRole("navigation", { name: "PaperForge policies" });
    fireEvent.click(within(policies).getByRole("link", { name }));
    expect(await screen.findByRole("heading", { level: 1, name })).toBeVisible();
  },
);

it.each(["Terms of Use", "Privacy Policy"])(
  "dismisses the admin denial when an educator opens %s",
  async (name) => {
    const message = "You need an admin account to open that page.";
    open("/admin");
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByTestId("location").textContent).toBe("/");
    fireEvent.click(screen.getByRole("link", { name }));
    expect(await screen.findByRole("heading", { level: 1, name })).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: "Back to dashboard" }));
    expect(await screen.findByRole("navigation", { name: "Main" })).toBeVisible();
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  },
);

it.each([
  ["/login", "Terms of Use", "Privacy Policy", "Back to sign in"],
  ["/register", "Privacy Policy", "Terms of Use", "Back to registration"],
])("keeps both policies public from %s", async (path, first, second, back) => {
  fetcher.mockImplementation(async () => new Response(null, { status: 401 }));
  open(path);
  fireEvent.click(await screen.findByRole("link", { name: first }));
  expect(await screen.findByRole("heading", { level: 1, name: first })).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: second }));
  expect(await screen.findByRole("heading", { level: 1, name: second })).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: back }));
  await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(path));
  expect(fetcher.mock.calls.every(([url]) => String(url).startsWith("/api/v1/auth/"))).toBe(true);
});

it.each([
  ["/terms", "Terms of Use"],
  ["/privacy", "Privacy Policy"],
])("allows a direct visit to %s when the session check fails", async (path, name) => {
  fetcher.mockRejectedValue(new TypeError("Offline"));
  open(path);
  expect(await screen.findByRole("heading", { name, level: 1 })).toBeVisible();
  expect(screen.getByRole("main", { name })).toHaveFocus();
  for (const heading of screen.getAllByRole("heading", { level: 2 })) {
    expect(heading.id).toBeTruthy();
    expect(screen.getAllByRole("link", { name: heading.textContent! })[0]).toHaveAttribute(
      "href",
      path + "#" + heading.id,
    );
  }
});

it.each([
  ["/editor", "/"],
  ["/exam", "/exams"],
  ["/quiz", "/quizzes"],
  ["/ingestion", "/sources"],
])("redirects %s", async (from, to) => {
  open(from);
  await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(to));
});
it.each(["quiz", "exam"] as const)("opens the exact saved %s from editor links", async (name) => {
  kind = name;
  open("/editor/" + id);
  await waitFor(() =>
    expect(screen.getByTestId("location").textContent).toBe(
      (name === "quiz" ? "/quizzes/" : "/exams/") + id,
    ),
  );
});
it.each(["bad-id", id])("explains missing or invalid links (%s)", async (value) => {
  open("/editor/" + value);
  expect(await screen.findByRole("alert")).toHaveTextContent("Assessment not found");
  await waitFor(() => expect(document.title).toBe("Assessment editor \u00b7 PaperForge"));
});
it.each([
  ["exams", "exam", "assessments"],
  ["quizzes", "quiz", "assessments"],
  ["slides", "slide deck", "slides"],
])("offers Retry and Back after a load failure in /%s", async (route, label, resource) => {
  const request = "/api/v1/" + resource;
  const fallback = fetcher.getMockImplementation()!;
  let loads = 0;
  fetcher.mockImplementation(async (url, init) =>
    url === request && ++loads === 1 ? new Response(null, { status: 503 }) : fallback(url, init),
  );
  open("/" + route + "/" + id);
  await screen.findByRole("heading", { name: "Could not load " + label });
  expect(screen.getByRole("button", { name: "Back" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("heading", { name: new RegExp(label + " not found", "i") });
  expect(loads).toBe(2);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/" + route));
});
it("opens the exam composer from the dashboard", async () => {
  open();
  fireEvent.click(await screen.findByRole("link", { name: /New exam/ }));
  await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/exams/new"));
  expect(await screen.findByRole("heading", { name: "New exam" })).toBeVisible();
});
it("shows a not-found page for an unknown route", async () => {
  open("/unknown");
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
});
it("redirects a protected API 401 with the current return path", async () => {
  open("/sources");
  await screen.findByRole("navigation", { name: "Main" });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await act(async () => {
    await expect(listCourses()).rejects.toMatchObject({ status: 401 });
  });
  await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/login/sources"));
});
it("pauses health checks when hidden and checks again on activation", async () => {
  open();
  await screen.findByTitle("Service: Connected");
  const calls = () => fetcher.mock.calls.filter(([url]) => url === "/api/v1/health").length;
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    expect(calls()).toBe(1);
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(calls()).toBe(2);
  } finally {
    hidden.mockRestore();
  }
});

it.each([
  ["exams", "Exams", "exam"],
  ["quizzes", "Quizzes", "quiz"],
  ["slides", "Slides", "slide deck"],
])("names the empty %s hub and offers a single creation action", async (route, title, label) => {
  open("/" + route);
  await screen.findByRole("heading", { name: "No " + route + " yet" });
  await waitFor(() => expect(document.title).toBe(title + " \u00b7 PaperForge"));
  fireEvent.click(screen.getByRole("button", { name: "New " + label }));
  await waitFor(() => expect(document.title).toBe("New " + label + " \u00b7 PaperForge"));
});
