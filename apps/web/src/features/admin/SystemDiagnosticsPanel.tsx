import { useId } from "react";

import { Button } from "../../components/ui/Button";
import type { AdminDiagnostics } from "../../lib/api/overhaul-contracts";
import type { Loadable } from "./useAdminConsole";

const TOTALS: ReadonlyArray<readonly [string, keyof AdminDiagnostics["counts"]]> = [
  ["Users", "users"],
  ["Educators", "educators"],
  ["Admins", "admins"],
  ["Courses", "courses"],
  ["Sources", "sources"],
  ["Assessments", "assessments"],
  ["Slide decks", "slideDecks"],
];

export function SystemDiagnosticsPanel({
  diagnostics: { data, loading, error },
  refreshDiagnostics,
}: {
  diagnostics: Loadable<AdminDiagnostics>;
  refreshDiagnostics: () => void;
}) {
  const heading = useId();
  const configuration =
    data &&
    ([
      ["AI provider", data.aiProvider],
      ["Model", data.aiModel],
      ["Base URL", data.aiBaseUrl],
      ["Vision mode", data.visionMode],
      ["Environment", data.nodeEnv],
      ["Database schema version", data.databaseSchemaVersion],
    ] as const);

  return (
    <section
      aria-labelledby={heading}
      className="min-w-0 rounded-xl border border-pf-border bg-pf-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={heading} className="text-lg font-semibold">
          System and AI provider
        </h2>
        <Button variant="secondary" size="sm" disabled={loading} onClick={refreshDiagnostics}>
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      {loading && !data && (
        <p role="status" className="mt-3 text-sm text-pf-muted">
          Loading diagnostics…
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-pf-error">
          {error} {data && "Showing the last loaded diagnostics."}
        </p>
      )}
      {data && configuration && (
        <div className="mt-4 grid gap-5 lg:grid-cols-2 lg:gap-8">
          <dl
            aria-label="Configuration"
            className="min-w-0 divide-y divide-pf-border border-t border-pf-border text-sm"
          >
            {configuration.map(([label, value]) => (
              <div
                key={label}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3 py-2"
              >
                <dt className="text-pf-muted">{label}</dt>
                <dd className="text-right tabular-nums [overflow-wrap:anywhere]">
                  {value ?? "Not set"}
                </dd>
              </div>
            ))}
          </dl>
          <dl
            aria-label="Totals"
            className="divide-y divide-pf-border border-t border-pf-border text-sm"
          >
            {TOTALS.map(([label, field]) => (
              <div key={field} className="flex justify-between gap-3 py-2">
                <dt className="text-pf-muted">{label}</dt>
                <dd className="text-right tabular-nums">{data.counts[field]}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  );
}
