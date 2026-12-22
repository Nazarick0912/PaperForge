import { Fragment, type ReactNode } from "react";
import { Navigate, Outlet, useLocation } from "react-router";

import { ErrorState } from "../../components/feedback/ErrorState";
import { LoadingState } from "../../components/feedback/LoadingState";
import { useAuth } from "./auth-context";

type GuardProps = { children?: ReactNode };

export function RequireAuth({ children }: GuardProps) {
  const auth = useAuth();
  const { pathname, search, hash } = useLocation();

  if (auth.status === "loading") return <LoadingState message="Checking your sign-in…" />;
  if (auth.status === "unauthenticated") {
    if (auth.sessionError) {
      return (
        <ErrorState
          title="Unable to check your sign-in"
          message="Check that PaperForge is running, then try again."
          actionLabel="Retry"
          onRetry={auth.refresh}
        />
      );
    }
    const state = auth.explicitLogout ? null : { from: { pathname, search, hash } };
    return <Navigate to="/login" replace state={state} />;
  }
  return <Fragment key={auth.user.id}>{children ?? <Outlet />}</Fragment>;
}

export function RequireAdmin({ children }: GuardProps) {
  const { user } = useAuth();
  return (
    <RequireAuth>
      {user?.role === "admin" ? (children ?? <Outlet />) : <Navigate to="/" replace />}
    </RequireAuth>
  );
}
