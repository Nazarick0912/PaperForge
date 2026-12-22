import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";

import { Button, Chip, TextField } from "../../components/studio";
import { getAuthConfig } from "../../lib/api/auth";
import { isApiClientError } from "../../lib/api/errors";
import type { AuthConfigResponse } from "@paperforge/shared";
import { AuthLayout, PasswordInput } from "./AuthLayout";
import { useAuth } from "./auth-context";
import { describeAuthError } from "./auth-errors";
import { resolveReturnPath } from "./return-path";

type DevAccount = AuthConfigResponse["devAccounts"][number];

export function LoginPage() {
  const auth = useAuth();
  const location = useLocation();
  const id = useId();
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [message, setMessage] = useState("");
  const [devAccounts, setDevAccounts] = useState<DevAccount[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    void getAuthConfig(controller.signal).then(
      (config) => {
        if (!controller.signal.aborted && config.devQuickFillEnabled) {
          setDevAccounts(
            [...config.devAccounts].sort(
              (a, b) => Number(a.role === "admin") - Number(b.role === "admin"),
            ),
          );
        }
      },
      () => {},
    );
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;

    const nextErrors = {
      email: email.trim() ? undefined : "Enter your email.",
      password: password ? undefined : "Enter your password.",
    };
    setMessage("");
    setErrors(nextErrors);
    if (nextErrors.email || nextErrors.password) {
      (nextErrors.email ? emailInput : passwordInput).current?.focus();
      return;
    }

    submitting.current = true;
    setPending(true);
    try {
      await auth.login({ email: email.trim(), password });
    } catch (error) {
      setMessage(describeAuthError(error, "login"));
      if (isApiClientError(error) && error.status === 401) passwordInput.current?.focus();
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function fill(account: DevAccount) {
    setEmail(account.email);
    setPassword(account.password);
    setErrors({});
    setMessage("");
    submitButton.current?.focus();
  }

  if (auth.status === "authenticated")
    return <Navigate to={resolveReturnPath(location.state)} replace />;

  return (
    <AuthLayout>
      {auth.status === "loading" ? (
        <p role="status" className="text-sm text-ed-ink-3">
          Checking your sign-in…
        </p>
      ) : (
        <>
          <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
          <form noValidate onSubmit={(event) => void submit(event)} className="mt-6 space-y-4">
            {message && (
              <p
                role="alert"
                className="rounded-lg border border-ed-danger bg-ed-danger-soft px-3 py-2 text-sm text-ed-danger"
              >
                {message}
              </p>
            )}
            <div className="space-y-1.5">
              <label htmlFor={`${id}-email`} className="block text-sm font-medium">
                Email
              </label>
              <TextField
                ref={emailInput}
                id={`${id}-email`}
                name="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email ? `${id}-email-error` : undefined}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setErrors((current) => ({ ...current, email: undefined }));
                }}
              />
              {errors.email && (
                <p id={`${id}-email-error`} className="text-sm text-ed-danger">
                  {errors.email}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-password`} className="block text-sm font-medium">
                Password
              </label>
              <PasswordInput
                ref={passwordInput}
                id={`${id}-password`}
                name="password"
                autoComplete="current-password"
                required
                value={password}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? `${id}-password-error` : undefined}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setErrors((current) => ({ ...current, password: undefined }));
                }}
              />
              {errors.password && (
                <p id={`${id}-password-error`} className="text-sm text-ed-danger">
                  {errors.password}
                </p>
              )}
            </div>
            <Button
              ref={submitButton}
              type="submit"
              variant="primary"
              className="w-full"
              disabled={pending}
            >
              {pending ? "Signing in…" : "Sign in"}
            </Button>
          </form>
          <p className="mt-4 text-sm text-ed-ink-3">
            New to PaperForge?{" "}
            <Link
              to="/register"
              state={location.state}
              className="rounded font-medium text-ed-accent underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ed-accent"
            >
              Create an account
            </Link>
          </p>
          {devAccounts.length > 0 && (
            <section
              aria-labelledby={`${id}-dev-heading`}
              className="mt-7 border-t border-ed-line pt-5"
            >
              <h2 id={`${id}-dev-heading`} className="text-sm font-semibold">
                Development test accounts
              </h2>
              <p className="mt-1 text-[13px] text-ed-ink-3">
                Fills the form above. Not available in production.
              </p>
              <ul className="mt-3 divide-y divide-ed-line">
                {devAccounts.map((account) => (
                  <li
                    key={account.email}
                    className="flex items-center justify-between gap-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium [overflow-wrap:anywhere]">
                          {account.label}
                        </span>
                        <Chip
                          className={
                            account.role === "admin" ? "bg-ed-accent-soft text-ed-accent" : ""
                          }
                        >
                          {account.role === "admin" ? "Admin" : "Educator"}
                        </Chip>
                      </div>
                      <p className="mt-0.5 text-[13px] text-ed-ink-3 [overflow-wrap:anywhere]">
                        {account.email}
                      </p>
                    </div>
                    <Button
                      variant={account.role === "educator" ? "secondary" : "ghost"}
                      compact
                      aria-label={`Fill ${account.label}`}
                      disabled={pending}
                      onClick={() => fill(account)}
                    >
                      Fill
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </AuthLayout>
  );
}
