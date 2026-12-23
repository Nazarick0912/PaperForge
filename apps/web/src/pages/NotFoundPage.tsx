import { ArrowLeft, Compass } from "lucide-react";
import { Link } from "react-router";

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-xl p-4 sm:p-8">
      <div className="grid justify-items-center gap-3 rounded-ed-panel border border-ed-line bg-ed-surface px-6 py-10 text-center">
        <Compass aria-hidden="true" className="size-8 text-ed-accent" />
        <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="text-ed-ink-2">Choose a section from the navigation to continue.</p>
        <Link to="/" className="ed-button ed-primary">
          <ArrowLeft aria-hidden="true" /> Return to Dashboard
        </Link>
      </div>
    </div>
  );
}
