import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";

import { Badge } from "../../components/ui/Badge";
import { useAuth } from "./auth-context";
import { describeAuthError } from "./auth-errors";

export function AccountMenu({ placement = "sidebar" }: { placement?: "sidebar" | "topbar" }) {
  const { user, logout } = useAuth();
  const panelId = useId();
  const widget = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !widget.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  if (!user) return null;

  const { displayName, email, role } = user;
  const initials = displayName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toUpperCase();
  const sidebar = placement === "sidebar";
  const Chevron = sidebar ? ChevronUp : ChevronDown;
  const actionClass =
    "block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-pf-bg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pf-primary";

  async function signOut() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await logout();
      setOpen(false);
    } catch (error) {
      setError(describeAuthError(error, "logout"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      ref={widget}
      className={`relative min-w-0 ${sidebar ? "w-full" : "max-w-full"}`}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (relatedTarget instanceof Node && !currentTarget.contains(relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={`Account for ${displayName} (${email})`}
        aria-expanded={open}
        aria-controls={panelId}
        className={`flex w-full min-w-0 items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 ${sidebar ? "border-pf-sidebar-border text-white hover:bg-pf-sidebar-hover focus-visible:outline-white" : "border-pf-border bg-pf-surface text-pf-text hover:bg-pf-bg focus-visible:outline-pf-primary"}`}
        onClick={() => setOpen(!open)}
      >
        <span
          aria-hidden="true"
          className={`flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold ${sidebar ? "bg-pf-sidebar-hover text-white" : "bg-pf-bg text-pf-text"}`}
        >
          {initials}
        </span>
        <span className={`min-w-0 flex-1 ${sidebar ? "" : "hidden max-w-48 sm:block"}`}>
          <span title={displayName} className="block truncate text-sm font-medium">
            {displayName}
          </span>
          <span
            title={email}
            className={`block truncate text-[13px] ${sidebar ? "text-slate-300" : "text-pf-muted"}`}
          >
            {email}
          </span>
        </span>
        <Chevron aria-hidden="true" className="size-4 shrink-0" />
      </button>
      <div
        id={panelId}
        hidden={!open}
        className={`absolute z-20 rounded-xl border border-pf-border bg-pf-surface text-pf-text shadow-sm ${sidebar ? "inset-x-0 bottom-full mb-2" : "top-full right-0 mt-2 w-60 max-w-[calc(100vw-2rem)]"}`}
      >
        <div className="space-y-1 border-b border-pf-border p-3 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold">{displayName}</p>
          <p className="text-[13px] text-pf-muted">{email}</p>
          <Badge variant={role === "admin" ? "primary" : "neutral"}>
            {role === "admin" ? "Admin" : "Educator"}
          </Badge>
        </div>
        <div className="p-1">
          {role === "admin" && (
            <Link to="/admin" className={actionClass} onClick={() => setOpen(false)}>
              Admin console
            </Link>
          )}
          <button
            type="button"
            className={`${actionClass} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
            aria-disabled={pending || undefined}
            onClick={() => void signOut()}
          >
            {pending ? "Signing out…" : "Sign out"}
          </button>
          {error && (
            <p role="alert" className="px-3 py-2 text-[13px] text-pf-error">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
