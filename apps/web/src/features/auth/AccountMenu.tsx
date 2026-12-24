import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import { PolicyLinks } from "../../components/PolicyLinks";
import { unsavedCount, useWorkspace } from "../../lib/workspace/workspace";
import { Chip, ConfirmDialog } from "../../components/studio";
import { useAuth } from "./auth-context";
import { describeAuthError } from "./auth-errors";

export function AccountMenu({
  placement = "sidebar",
  status,
}: {
  placement?: "sidebar" | "topbar";
  status?: ReactNode;
}) {
  const { user, logout } = useAuth();
  const panelId = useId();
  const triggerId = useId();
  const widget = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const count = unsavedCount(useWorkspace());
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
    "block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-ed-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ed-accent";

  async function signOut() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await logout();
      setOpen(false);
    } catch (error) {
      setOpen(true);
      setError(describeAuthError(error, "logout"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      ref={widget}
      className={`relative min-w-0 ${sidebar ? "ed-sidebar-account w-full" : "max-w-full"}`}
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
      <div className={sidebar ? "relative rounded-lg border border-ed-board-line" : undefined}>
        <button
          ref={trigger}
          id={triggerId}
          type="button"
          aria-label={`Account for ${displayName} (${email})`}
          aria-expanded={open}
          aria-controls={panelId}
          className={`flex w-full min-w-0 items-center gap-2.5 rounded-lg py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 ${sidebar ? "ed-account-trigger text-white hover:bg-ed-board-2 focus-visible:outline-white" : "border border-ed-line bg-ed-surface px-2.5 text-ed-ink hover:bg-ed-canvas focus-visible:outline-ed-accent"}`}
          onClick={() => setOpen(!open)}
        >
          <span
            aria-hidden="true"
            className={`flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold ${sidebar ? "bg-ed-board-2 text-white" : "bg-ed-canvas text-ed-ink"}`}
          >
            {initials}
          </span>
          <span className={`min-w-0 flex-1 ${sidebar ? "ed-wide" : "hidden max-w-48 sm:block"}`}>
            <span title={displayName} className="block truncate text-sm font-medium">
              {displayName}
            </span>
            <span
              title={email}
              className={`block truncate text-[13px] ${sidebar ? "text-slate-300" : "text-ed-ink-3"}`}
            >
              {email}
            </span>
          </span>
          <Chevron aria-hidden="true" className={`size-4 shrink-0 ${sidebar ? "ed-wide" : ""}`} />
        </button>
        {/* The status sits on the avatar. As a label it keeps its tooltip and still opens the menu. */}
        {status && <label htmlFor={triggerId}>{status}</label>}
      </div>
      <div
        id={panelId}
        hidden={!open}
        className={`rounded-xl border border-ed-line bg-ed-surface text-ed-ink shadow-sm ${sidebar ? "ed-account-panel" : "absolute top-full right-0 z-20 mt-2 w-60 max-w-[calc(100vw-2rem)]"}`}
      >
        <div className="space-y-1 border-b border-ed-line p-3 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold">{displayName}</p>
          <p className="text-[13px] text-ed-ink-3">{email}</p>
          <Chip className={role === "admin" ? "bg-ed-accent-soft text-ed-accent" : ""}>
            {role === "admin" ? "Admin" : "Educator"}
          </Chip>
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
            onClick={() => {
              if (count) {
                setOpen(false);
                trigger.current?.focus();
                setConfirm(true);
              } else void signOut();
            }}
          >
            {pending ? "Signing out…" : "Sign out"}
          </button>
          {error && (
            <p role="alert" className="px-3 py-2 text-[13px] text-ed-danger">
              {error}
            </p>
          )}
        </div>
        {sidebar && <PolicyLinks placement="account" />}
      </div>
      <ConfirmDialog
        open={confirm}
        title="Discard changes and sign out?"
        confirmLabel="Sign out and discard"
        onClose={() => setConfirm(false)}
        onConfirm={() => void signOut()}
      >
        {count} {count === 1 ? "document has" : "documents have"} unsaved changes or suggestions to
        review. Signing out will discard both in this tab.
      </ConfirmDialog>
    </div>
  );
}
