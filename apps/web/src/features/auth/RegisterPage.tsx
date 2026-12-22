import { Check } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";

import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { isApiClientError } from "../../lib/api/errors";
import { AuthLayout, PasswordInput } from "./AuthLayout";
import { useAuth } from "./auth-context";
import { describeAuthError } from "./auth-errors";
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
  const [passwordChecked, setPasswordChecked] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({});
  const [message, setMessage] = useState("");
  const passwordMeetsMinimum = password.length >= 8;
  const passwordInvalid = passwordChecked && !passwordMeetsMinimum;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;

    const nextErrors = {
      name: displayName.trim() ? undefined : "Enter your name.",
      email: /^[^\s@]+@[^\s@]+$/.test(email.trim()) ? undefined : "Enter a valid email address.",
    };
    setErrors(nextErrors);
    setMessage("");
    setPasswordChecked(true);
    if (nextErrors.name || nextErrors.email || !passwordMeetsMinimum) {
      const firstInvalid = nextErrors.name
        ? nameInput
        : nextErrors.email
          ? emailInput
          : passwordInput;
      firstInvalid.current?.focus();
      return;
    }

    submitting.current = true;
    setPending(true);
    try {
      await auth.register({ email: email.trim(), password, displayName: displayName.trim() });
    } catch (error) {
      const text = describeAuthError(error, "register");
      if (isApiClientError(error) && error.status === 409) {
        setErrors({ email: text });
        emailInput.current?.focus();
      } else {
        setMessage(text);
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  if (auth.status === "authenticated")
    return <Navigate to={resolveReturnPath(location.state)} replace />;

  return (
    <AuthLayout>
      {auth.status === "loading" ? (
        <p role="status" className="text-sm text-pf-muted">
          Checking your sign-in…
        </p>
      ) : (
        <>
          <h1 className="text-3xl font-semibold tracking-tight">Create your account</h1>
          <p className="mt-2 text-sm text-pf-muted">New accounts start as educator accounts.</p>
          <form noValidate onSubmit={(event) => void submit(event)} className="mt-6 space-y-4">
            {message && (
              <p
                role="alert"
                className="rounded-lg border border-pf-error bg-pf-error-soft px-3 py-2 text-sm text-pf-error"
              >
                {message}
              </p>
            )}
            <div className="space-y-1.5">
              <label htmlFor={`${id}-name`} className="block text-sm font-medium">
                Name
              </label>
              <Input
                ref={nameInput}
                id={`${id}-name`}
                name="displayName"
                autoComplete="name"
                required
                value={displayName}
                hasError={Boolean(errors.name)}
                aria-describedby={errors.name ? `${id}-name-error` : undefined}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  setErrors((current) => ({ ...current, name: undefined }));
                }}
              />
              {errors.name && (
                <p id={`${id}-name-error`} className="text-sm text-pf-error">
                  {errors.name}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-email`} className="block text-sm font-medium">
                Email
              </label>
              <Input
                ref={emailInput}
                id={`${id}-email`}
                name="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                hasError={Boolean(errors.email)}
                aria-describedby={errors.email ? `${id}-email-error` : undefined}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setErrors((current) => ({ ...current, email: undefined }));
                }}
              />
              {errors.email && (
                <p id={`${id}-email-error`} className="text-sm text-pf-error">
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
                hasError={passwordInvalid}
                aria-describedby={`${id}-password-hint`}
                onBlur={() => setPasswordChecked(true)}
                onChange={(event) => setPassword(event.target.value)}
              />
              <p
                id={`${id}-password-hint`}
                className={`flex items-center gap-1 text-[13px] ${passwordMeetsMinimum ? "text-pf-success" : passwordInvalid ? "text-pf-error" : "text-pf-muted"}`}
              >
                {passwordMeetsMinimum && <Check aria-hidden="true" className="size-4" />}
                At least 8 characters
              </p>
            </div>
            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? "Creating account…" : "Create account"}
            </Button>
          </form>
          <p className="mt-4 text-sm text-pf-muted">
            Already have an account?{" "}
            <Link
              to="/login"
              state={location.state}
              className="rounded font-medium text-pf-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
            >
              Sign in
            </Link>
          </p>
        </>
      )}
    </AuthLayout>
  );
}
