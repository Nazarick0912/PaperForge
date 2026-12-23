import {
  Fragment,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { Navigate, Outlet, useLocation, useNavigate, useNavigationType } from "react-router";

import { Button } from "../../components/studio";
import { dismiss, toastWarning, useNotices } from "../../lib/workspace/notifications";
import { useAuth } from "./auth-context";

type GuardProps = { children?: ReactNode };
const ADMIN_DENIAL = "You need an admin account to open that page.";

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
  return (
    <Fragment key={auth.user.id}>
      <DismissAdminDenialOnNavigation />
      {children ?? <Outlet />}
    </Fragment>
  );
}

function DismissAdminDenialOnNavigation() {
  const { key, pathname } = useLocation();
  const navigation = useNavigationType();
  const notices = useNotices();
  const dismissDenial = useEffectEvent(() => {
    for (const notice of notices) if (notice.message === ADMIN_DENIAL) dismiss(notice);
  });
  useLayoutEffect(() => {
    if (pathname !== "/" || navigation === "POP") dismissDenial();
  }, [key, pathname, navigation]);
  return null;
}

export function RequireAdmin({ children }: GuardProps) {
  const { user } = useAuth();
  return (
    <RequireAuth>{user?.role === "admin" ? (children ?? <Outlet />) : <AdminDenied />}</RequireAuth>
  );
}

function AdminDenied() {
  const navigate = useNavigate();
  const redirected = useRef(false);
  useEffect(() => {
    if (redirected.current) return;
    redirected.current = true;
    toastWarning(ADMIN_DENIAL);
    void navigate("/", { replace: true });
  }, [navigate]);
  return null;
}
