import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import * as api from "../../lib/api/auth";
import { ApiClientError, isApiClientError } from "../../lib/api/errors";
import type { AuthUser } from "../../lib/api/overhaul-contracts";
import { AuthContext, type Session } from "./auth-context";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({
    status: "loading",
    user: null,
    sessionError: null,
  });
  const check = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    check.current?.abort();
    const controller = new AbortController();
    check.current = controller;
    try {
      const user = await api.getCurrentUser(controller.signal);
      if (!controller.signal.aborted)
        setSession({ status: "authenticated", user, sessionError: null });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isApiClientError(error) && error.status === 401) {
        setSession({ status: "unauthenticated", user: null, sessionError: null });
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
    return () => check.current?.abort();
  }, [refresh]);

  async function signIn(request: Promise<AuthUser>) {
    const user = await request;
    check.current?.abort();
    setSession({ status: "authenticated", user, sessionError: null });
    return user;
  }

  async function logout() {
    try {
      await api.logout();
    } catch (error) {
      if (!isApiClientError(error) || error.status !== 401) throw error;
    }
    check.current?.abort();
    setSession({ status: "unauthenticated", user: null, sessionError: null, explicitLogout: true });
  }

  return (
    <AuthContext.Provider
      value={{
        ...session,
        login: (input) => signIn(api.login(input)),
        register: (input) => signIn(api.registerAccount(input)),
        logout,
        refresh,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
