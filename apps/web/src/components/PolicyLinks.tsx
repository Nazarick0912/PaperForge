import { Link, useLocation } from "react-router";

const links = [
  ["/terms", "Terms of Use"],
  ["/privacy", "Privacy Policy"],
] as const;

export function PolicyLinks({ sidebar = false }: { sidebar?: boolean }) {
  const location = useLocation();
  const state = sidebar
    ? null
    : { register: location.pathname === "/register", auth: location.state };

  return (
    <nav
      aria-label="PaperForge policies"
      className={
        sidebar
          ? "ed-policy-links text-ed-board-ink-2"
          : "mt-6 flex flex-wrap gap-x-5 border-t border-ed-line pt-3 text-ed-accent"
      }
    >
      {links.map(([to, label]) => (
        <Link
          key={to}
          to={to}
          state={state}
          className="rounded py-2 text-center text-xs font-medium underline-offset-4 hover:underline"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
