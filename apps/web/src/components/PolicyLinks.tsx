import { Link, useLocation } from "react-router";

const links = [
  ["/terms", "Terms of Use"],
  ["/privacy", "Privacy Policy"],
] as const;

export function PolicyLinks({
  placement = "auth",
}: {
  placement?: "auth" | "sidebar" | "account";
}) {
  const location = useLocation();
  const state =
    placement === "auth"
      ? { register: location.pathname === "/register", auth: location.state }
      : null;

  return (
    <nav
      aria-label="PaperForge policies"
      className={
        placement === "sidebar"
          ? "ed-policy-links text-ed-board-ink-2"
          : placement === "account"
            ? "ed-account-policies border-t border-ed-line p-1"
            : "mt-6 flex flex-wrap gap-x-5 border-t border-ed-line pt-3 text-ed-accent"
      }
    >
      {links.map(([to, label]) => (
        <Link
          key={to}
          to={to}
          state={state}
          className={
            placement === "account"
              ? "block rounded-lg px-3 py-2 text-sm hover:bg-ed-canvas focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ed-accent"
              : "rounded py-2 text-center text-xs font-medium underline-offset-4 hover:underline"
          }
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
