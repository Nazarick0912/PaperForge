import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { onUnauthorized } from "../../lib/api/client";
import { setWorkspaceUser } from "../../lib/workspace/library";
import * as api from "../../lib/api/auth";
import { ApiClientError, isApiClientError } from "../../lib/api/errors";
import type { AuthUser } from "@paperforge/shared";
import { AuthContext, type Session } from "./auth-context";
import { DismissAdminDenialOnNavigation } from "./guards";

type SessionChange = { kind: "signIn" | "logout"; recheck: boolean };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({
    status: "loading",
    user: null,
    sessionError: null,
  });
  const check = useRef<AbortController | null>(null);
  const pending = useRef<SessionChange | null>(null);

  useEffect(
    () =>
      onUnauthorized(() => {
        if (pending.current) return;
        check.current?.abort();
        setWorkspaceUser(null);
        setSession((current) =>
          current.status === "unauthenticated" && current.explicitLogout
            ? current
            : { status: "unauthenticated", user: null, sessionError: null, explicitLogout: false },
        );
      }),
    [],
  );
  const refresh = useCallback(async (reason?: "activation") => {
    check.current?.abort();
    const controller = new AbortController();
    check.current = controller;
    const superseded = () => reason === "activation" && pending.current !== null;
    try {
      const user = await api.getCurrentUser(controller.signal);
      if (!controller.signal.aborted && !superseded()) {
        setWorkspaceUser(user.id);
        setSession({ status: "authenticated", user, sessionError: null });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const unauthorized = isApiClientError(error) && error.status === 401;
      const logoutPending = pending.current?.kind === "logout";
      if (superseded() && !(unauthorized && logoutPending)) return;
      if (unauthorized) {
        setWorkspaceUser(null);
        setSession((current) => ({
          status: "unauthenticated",
          user: null,
          sessionError: null,
          explicitLogout:
            logoutPending ||
            (current.status === "unauthenticated" && current.explicitLogout === true),
        }));
        return;
      }
      const sessionError = isApiClientError(error)
        ? error
        : new ApiClientError({
            kind: "network",
            message: "Unable to check your sign-in.",
            cause: error,
          });
      setSession((current) =>
        current.status === "authenticated"
          ? { ...current, sessionError }
          : { status: "unauthenticated", user: null, sessionError },
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
    let scheduled: number | undefined;
    function onActivate() {
      if (document.visibilityState !== "visible") return;
      if (pending.current) {
        pending.current.recheck = true;
        return;
      }
      if (scheduled !== undefined) return;
      scheduled = window.setTimeout(() => {
        scheduled = undefined;
        if (document.visibilityState !== "visible") return;
        if (pending.current) pending.current.recheck = true;
        else void refresh("activation");
      }, 0);
    }
    window.addEventListener("focus", onActivate);
    document.addEventListener("visibilitychange", onActivate);
    return () => {
      window.removeEventListener("focus", onActivate);
      document.removeEventListener("visibilitychange", onActivate);
      window.clearTimeout(scheduled);
      check.current?.abort();
    };
  }, [refresh]);

  async function changeSession<T extends AuthUser | null>(
    kind: SessionChange["kind"],
    request: Promise<T>,
  ) {
    const change = { kind, recheck: pending.current?.recheck ?? false };
    pending.current = change;
    try {
      const user = await request;
      if (pending.current === change) {
        check.current?.abort();
        setWorkspaceUser(user?.id ?? null, { discardDrafts: kind === "logout" });
        setSession(
          user
            ? { status: "authenticated", user, sessionError: null }
            : { status: "unauthenticated", user: null, sessionError: null, explicitLogout: true },
        );
      }
      return user;
    } finally {
      // A superseded response can still change the browser cookie. Reconcile after the latest write.
      if (pending.current === change) {
        pending.current = null;
        if (change.recheck) void refresh();
      } else if (pending.current) {
        pending.current.recheck = true;
      } else {
        void refresh();
      }
    }
  }

  async function signOut() {
    try {
      await api.logout();
    } catch (error) {
      if (!isApiClientError(error) || error.status !== 401) throw error;
    }
    return null;
  }

  return (
    <AuthContext.Provider
      value={{
        ...session,
        login: (input) => changeSession("signIn", api.login(input)),
        register: (input) => changeSession("signIn", api.registerAccount(input)),
        logout: async () => {
          await changeSession("logout", signOut());
        },
        refresh,
      }}
    >
      <DismissAdminDenialOnNavigation />
      {children}
    </AuthContext.Provider>
  );
}
