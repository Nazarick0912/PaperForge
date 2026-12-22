import { createContext, useContext } from "react";

import type { login, registerAccount } from "../../lib/api/auth";
import type { ApiClientError } from "../../lib/api/errors";
import type { AuthUser } from "../../lib/api/overhaul-contracts";

export type Session =
  | { status: "loading"; user: null; sessionError: null }
  | {
      status: "unauthenticated";
      user: null;
      sessionError: ApiClientError | null;
      explicitLogout?: boolean;
    }
  | { status: "authenticated"; user: AuthUser; sessionError: ApiClientError | null };

export type AuthContextValue = Session & {
  login(input: Parameters<typeof login>[0]): Promise<AuthUser>;
  register(input: Parameters<typeof registerAccount>[0]): Promise<AuthUser>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
};

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error("useAuth must be used inside AuthProvider.");
  return auth;
}
