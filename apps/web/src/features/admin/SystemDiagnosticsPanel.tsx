import { useId } from "react";

import { Button } from "../../components/studio";
import type { AdminDiagnostics } from "@paperforge/shared";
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
      className="min-w-0 rounded-xl border border-ed-line bg-ed-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={heading} className="text-lg font-semibold">
          System and AI provider
        </h2>
        <Button variant="secondary" compact disabled={loading} onClick={refreshDiagnostics}>
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      {loading && !data && (
        <p role="status" className="mt-3 text-sm text-ed-ink-3">
          Loading diagnostics…
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-ed-danger">
          {error} {data && "Showing the last loaded diagnostics."}
        </p>
      )}
      {data && configuration && (
        <div className="mt-4 grid gap-5 lg:grid-cols-2 lg:gap-8">
          <dl
            aria-label="Configuration"
            className="min-w-0 divide-y divide-ed-line border-t border-ed-line text-sm"
          >
            {configuration.map(([label, value]) => (
              <div
                key={label}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3 py-2"
              >
                <dt className="text-ed-ink-3">{label}</dt>
                <dd className="text-right tabular-nums [overflow-wrap:anywhere]">
                  {value ?? "Not set"}
                </dd>
              </div>
            ))}
          </dl>
          <dl
            aria-label="Totals"
            className="divide-y divide-ed-line border-t border-ed-line text-sm"
          >
            {TOTALS.map(([label, field]) => (
              <div key={field} className="flex justify-between gap-3 py-2">
                <dt className="text-ed-ink-3">{label}</dt>
                <dd className="text-right tabular-nums">{data.counts[field]}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  );
}
