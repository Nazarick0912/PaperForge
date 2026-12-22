import { Fragment, type ReactNode } from "react";
import { Navigate, Outlet, useLocation } from "react-router";

import { Button } from "../../components/studio";
import { useAuth } from "./auth-context";

type GuardProps = { children?: ReactNode };

export function RequireAuth({ children }: GuardProps) {
  const auth = useAuth();
  const { pathname, search, hash } = useLocation();

  if (auth.status === "loading")
    return (
      <p role="status" className="ed-root p-4 text-ed-ink-2">
        Checking your sign-in…
      </p>
    );
  if (auth.status === "unauthenticated") {
    if (auth.sessionError) {
      return (
        <section className="ed-root grid justify-items-start gap-2 p-4">
          <h1 className="font-semibold">Unable to check your sign-in</h1>
          <p role="alert" className="text-ed-danger">
            {auth.sessionError.message}
          </p>
          <Button onClick={() => void auth.refresh()}>Retry</Button>
        </section>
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
