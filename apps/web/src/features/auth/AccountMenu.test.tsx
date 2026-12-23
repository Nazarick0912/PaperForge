import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";

import { newQuiz, setWorkingCopy, setReview, getWorkspace } from "../../lib/workspace";
import { AccountMenu } from "./AccountMenu";
import { AuthProvider } from "./AuthProvider";

function renderMenu(role: "admin" | "educator", logoutStatus: number | Promise<number> = 200) {
  const user = {
    id: "00000000-0000-4000-8000-000000000001",
    email: "mira@example.test",
    displayName: "Mira Tan",
    role,
    disabled: false,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  };
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (url === "/api/v1/auth/me") return Response.json({ user });
    if (url === "/api/v1/auth/logout") {
      return Response.json({ ok: true }, { status: await logoutStatus });
    }
    throw new Error(`Unexpected request ${String(url)}`);
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <MemoryRouter>
      <AuthProvider>
        <button type="button">Outside</button>
        <AccountMenu placement="topbar" />
        <Routes>
          <Route path="/" element={null} />
          <Route path="/admin" element={<h1>Admin destination</h1>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  return fetcher;
}

async function openMenu() {
  const trigger = await screen.findByRole("button", {
    name: "Account for Mira Tan (mira@example.test)",
  });
  fireEvent.click(trigger);
  return trigger;
}

afterEach(() => vi.unstubAllGlobals());

it("offers the admin route to admins and closes on navigation", async () => {
  renderMenu("admin");
  const trigger = await openMenu();
  fireEvent.click(screen.getByRole("link", { name: "Admin console" }));
  expect(await screen.findByRole("heading", { name: "Admin destination" })).toBeVisible();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("omits the admin route for educators and closes on Escape and outside pointer", async () => {
  renderMenu("educator");
  const trigger = await openMenu();
  expect(screen.queryByRole("link", { name: "Admin console" })).not.toBeInTheDocument();
  const signOut = screen.getByRole("button", { name: "Sign out" });
  signOut.focus();
  fireEvent.keyDown(signOut, { key: "Escape" });
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(trigger);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("keeps the panel open on blur without a focus target and closes when focus moves outside", async () => {
  renderMenu("educator");
  const trigger = await openMenu();
  trigger.focus();
  fireEvent.blur(trigger, { relatedTarget: null });
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();

  const outside = screen.getByRole("button", { name: "Outside" });
  act(() => outside.focus());
  expect(outside).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("removes the account control after sign-out", async () => {
  const fetcher = renderMenu("educator");
  await openMenu();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Account for/ })).not.toBeInTheDocument(),
  );
  expect(fetcher).toHaveBeenCalledWith(
    "/api/v1/auth/logout",
    expect.objectContaining({ method: "POST" }),
  );
});

it("keeps the panel open and offers another attempt if sign-out fails", async () => {
  let finishLogout!: (status: number) => void;
  const logoutStatus = new Promise<number>((resolve) => {
    finishLogout = resolve;
  });
  const fetcher = renderMenu("educator", logoutStatus);
  const trigger = await openMenu();
  const signOut = screen.getByRole("button", { name: "Sign out" });
  signOut.focus();
  fireEvent.click(signOut);
  expect(signOut).toHaveAccessibleName("Signing out…");
  expect(signOut).toHaveFocus();
  expect(signOut).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(signOut);
  expect(fetcher.mock.calls.filter(([url]) => url === "/api/v1/auth/logout")).toHaveLength(1);
  finishLogout(500);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "You're still signed in. Try signing out again.",
  );
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
});

it("counts distinct unsaved documents and waits for confirmation before discarding", async () => {
  const fetcher = renderMenu("educator");
  const trigger = await openMenu();
  const doc = newQuiz();
  const pending = { item: doc.questions[0]!, label: "Rewrite" };
  act(() => {
    setWorkingCopy(doc);
    setReview(doc.id, pending.item.id, { pending });
    setReview(crypto.randomUUID(), pending.item.id, { pending });
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "2 documents have unsaved changes or suggestions to review",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(fetcher.mock.calls.some(([url]) => url === "/api/v1/auth/logout")).toBe(false);
  expect(getWorkspace().workingCopies[doc.id]).toEqual(doc);
  if (trigger.getAttribute("aria-expanded") === "false") fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out and discard" }));
  await waitFor(() => expect(getWorkspace().userId).toBeNull());
  expect(getWorkspace().workingCopies).toEqual({});
  expect(getWorkspace().reviews).toEqual({});
});
