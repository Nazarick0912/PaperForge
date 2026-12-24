import { isApiClientError } from "../../lib/api/errors";

const requiredMessages = {
  displayName: "Enter your name.",
  email: "Enter your email.",
  password: "Enter your password.",
};

type AuthField = keyof typeof requiredMessages;
export type AuthFieldErrors = Partial<Record<AuthField, string>>;

export function authFieldErrors(
  issues: readonly {
    path: readonly PropertyKey[];
    code: string;
    minimum?: number | bigint;
    maximum?: number | bigint;
  }[],
  values: Partial<Record<AuthField, string>>,
): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  for (const issue of issues) {
    const field = issue.path[0];
    if (field !== "displayName" && field !== "email" && field !== "password") continue;
    if (errors[field]) continue;
    const value = values[field] ?? "";
    if (field !== "password" ? !value.trim() : !value) {
      errors[field] = requiredMessages[field];
    } else if (issue.code === "too_big") {
      errors[field] = `Use ${issue.maximum} characters or fewer.`;
    } else if (issue.code === "too_small") {
      errors[field] = `Use at least ${issue.minimum} characters.`;
    } else if (field === "email") {
      errors.email = "Enter a valid email address.";
    }
  }
  return errors;
}

export function serverAuthFieldErrors(
  error: unknown,
  action: "login" | "register",
): AuthFieldErrors {
  if (!isApiClientError(error)) return {};
  if (error.status === 409 && action === "register")
    return { email: describeAuthError(error, action) };
  if (error.apiCode !== "VALIDATION_ERROR") return {};
  // Auth errors have a plain message and no structured field metadata.
  const field = /^(?:invalid\s+)?(email|password|display\s*name|name)\b/i
    .exec(error.message)?.[1]
    ?.toLowerCase();
  if (field === "email" || field === "password") return { [field]: error.message };
  if (field && action === "register") return { displayName: error.message };
  return {};
}

export const CONNECTION_ERROR =
  "PaperForge can't be reached. Check that it's running, then try again.";

// The API's Host check (middleware/local-only.ts) also answers 403, so its message tells it apart.
function wrongAddress({ message }: { message: string }) {
  if (!/PaperForge loopback address/.test(message)) return undefined;
  const { origin, port } = window.location;
  const address = "http://127.0.0.1" + (port && ":" + port);
  return (
    "PaperForge can't be used from this address. Open " +
    (address === origin ? "the address shown when PaperForge started." : address + " instead.")
  );
}

export function describeAuthError(error: unknown, action: "login" | "register" | "logout"): string {
  if (isApiClientError(error)) {
    if (error.kind === "network" || error.kind === "timeout") return CONNECTION_ERROR;
    if (error.status === 401 && action === "login") return "Email or password is incorrect.";
    if (error.status === 403)
      return wrongAddress(error) ?? "This account is disabled. Ask an administrator to restore it.";
    if (error.status === 409 && action === "register")
      return "An account with this email already exists. Sign in instead.";
    if (error.status === 400 || error.status === 422)
      return "Check the details you entered and try again.";
    if (error.status === 429) return "Too many attempts. Wait a minute, then try again.";
  }
  return action === "logout"
    ? "You're still signed in. Try signing out again."
    : "Something went wrong. Try again.";
}
