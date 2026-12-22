import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import * as api from "../../lib/api/auth";
import { ApiClientError, isApiClientError } from "../../lib/api/errors";
import type { AuthUser } from "../../lib/api/overhaul-contracts";
import { AuthContext, type Session } from "./auth-context";

type SessionChange = { kind: "signIn" | "logout"; recheck: boolean };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({
    status: "loading",
    user: null,
    sessionError: null,
  });
  const check = useRef<AbortController | null>(null);
  const pending = useRef<SessionChange | null>(null);

  const refresh = useCallback(async (reason?: "activation") => {
    check.current?.abort();
    const controller = new AbortController();
    check.current = controller;
    const superseded = () => reason === "activation" && pending.current !== null;
    try {
      const user = await api.getCurrentUser(controller.signal);
      if (!controller.signal.aborted && !superseded())
        setSession({ status: "authenticated", user, sessionError: null });
    } catch (error) {
      if (controller.signal.aborted) return;
      const unauthorized = isApiClientError(error) && error.status === 401;
      const explicitLogout = pending.current?.kind === "logout";
      if (superseded() && !(unauthorized && explicitLogout)) return;
      if (unauthorized) {
        setSession({
          status: "unauthenticated",
          user: null,
          sessionError: null,
          explicitLogout,
        });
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
      if (document.visibilityState !== "visible" || pending.current || scheduled !== undefined)
        return;
      scheduled = window.setTimeout(() => {
        scheduled = undefined;
        if (!pending.current && document.visibilityState === "visible") void refresh("activation");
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
      {children}
    </AuthContext.Provider>
  );
}
