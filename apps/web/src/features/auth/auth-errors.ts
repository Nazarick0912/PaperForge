import { isApiClientError } from "../../lib/api/errors";

export const CONNECTION_ERROR =
  "PaperForge can't be reached. Check that it's running, then try again.";

export function describeAuthError(error: unknown, action: "login" | "register" | "logout"): string {
  if (isApiClientError(error)) {
    if (error.kind === "network" || error.kind === "timeout") return CONNECTION_ERROR;
    if (error.status === 401 && action === "login") return "Email or password is incorrect.";
    if (error.status === 403)
      return "This account is disabled. Ask an administrator to restore it.";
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
