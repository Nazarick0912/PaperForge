import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Link, Navigate, useLocation } from "react-router";

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RegisterRequestSchema,
} from "@paperforge/shared";
import { Button, PageHeader, TextField } from "../../components/studio";
import { AuthLayout, PasswordInput } from "./AuthLayout";
import { useAuth } from "./auth-context";
import {
  authFieldErrors,
  describeAuthError,
  serverAuthFieldErrors,
  type AuthFieldErrors,
} from "./auth-errors";
import { resolveReturnPath } from "./return-path";

export function RegisterPage() {
  const auth = useAuth();
  const location = useLocation();
  const id = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<AuthFieldErrors>({});
  const [message, setMessage] = useState("");

  function showFieldErrors(next: AuthFieldErrors) {
    const first = next.displayName
      ? nameInput
      : next.email
        ? emailInput
        : next.password
          ? passwordInput
          : null;
    if (!first) return false;
    flushSync(() => setErrors(next));
    first.current?.focus();
    return true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;

    const values = { displayName, email, password };
    const request = RegisterRequestSchema.safeParse(values);
    setMessage("");
    if (!request.success) {
      showFieldErrors(authFieldErrors(request.error.issues, values));
      return;
    }

    setErrors({});
    submitting.current = true;
    setPending(true);
    try {
      await auth.register(request.data);
    } catch (error) {
      if (!showFieldErrors(serverAuthFieldErrors(error, "register")))
        setMessage(describeAuthError(error, "register"));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  if (auth.status === "authenticated")
    return <Navigate to={resolveReturnPath(location.state)} replace />;

  return (
    <AuthLayout title="Create your account">
      {auth.status === "loading" ? (
        <p role="status" className="text-sm text-ed-ink-3">
          Checking your sign-in…
        </p>
      ) : (
        <>
          <PageHeader title="Create your account" />
          <p className="mt-2 text-sm text-ed-ink-3">New accounts start as educator accounts.</p>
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
              <label htmlFor={`${id}-name`} className="block text-sm font-medium">
                Name
              </label>
              <TextField
                ref={nameInput}
                id={`${id}-name`}
                name="displayName"
                autoComplete="name"
                required
                value={displayName}
                aria-invalid={Boolean(errors.displayName)}
                aria-describedby={errors.displayName ? `${id}-name-error` : undefined}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  setErrors((current) => ({ ...current, displayName: undefined }));
                }}
              />
              {errors.displayName && (
                <p id={`${id}-name-error`} className="text-sm text-ed-danger">
                  {errors.displayName}
                </p>
              )}
            </div>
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
                autoComplete="new-password"
                required
                value={password}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={`${id}-password-hint`}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setErrors((current) => ({ ...current, password: undefined }));
                }}
              />
              <p
                id={`${id}-password-hint`}
                className={`text-sm ${errors.password ? "text-ed-danger" : "text-ed-ink-3"}`}
              >
                {errors.password ??
                  `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`}
              </p>
            </div>
            <Button type="submit" variant="primary" className="w-full" disabled={pending}>
              {pending ? "Creating account…" : "Create account"}
            </Button>
          </form>
          <p className="mt-4 text-sm text-ed-ink-3">
            Already have an account?{" "}
            <Link
              to="/login"
              state={location.state}
              className="rounded font-medium text-ed-accent underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ed-accent"
            >
              Sign in
            </Link>
          </p>
        </>
      )}
    </AuthLayout>
  );
}
