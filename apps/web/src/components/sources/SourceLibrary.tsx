import type { SourceList } from "@paperforge/shared";
import { useEffect, useState } from "react";
import { requestSources } from "../../lib/api/sources";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";

export function SourceLibrary({ onOpen }: { readonly onOpen: (id: string) => void }) {
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<SourceList | "error">();
  const cursor = pages.at(-1);

  useEffect(() => {
    const controller = new AbortController();
    void requestSources(controller.signal, cursor).then(
      (list) => {
        if (!controller.signal.aborted) setResult(list);
      },
      () => {
        if (!controller.signal.aborted) setResult("error");
      },
    );
    return () => controller.abort();
  }, [cursor, attempt]);

  const list = result === "error" ? undefined : result;
  return (
    <Card className="space-y-3 p-5" role="region" aria-label="Source library">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Source library</h2>
        <Button
          variant="secondary"
          onClick={() => {
            setResult(undefined);
            setPages([undefined]);
            setAttempt((value) => value + 1);
          }}
        >
          {result === "error" ? "Retry source library" : "Refresh sources"}
        </Button>
      </div>
      {result === undefined && <p role="status">Loading source library…</p>}
      {result === "error" && (
        <p role="alert" className="text-sm text-red-700">
          Could not load the source library.
        </p>
      )}
      {list?.sources.length === 0 && (
        <p className="text-sm text-pf-muted">
          {cursor ? "No more saved sources." : "No saved sources yet."}
        </p>
      )}
      {list && list.sources.length > 0 && (
        <ul className="divide-y divide-pf-border">
          {list.sources.map((source) => (
            <li key={source.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0">
                <p className="wrap-break-word font-medium">
                  {source.fileName ?? "Filename unavailable"}
                </p>
                <p className="flex flex-wrap items-center gap-2 text-sm text-pf-muted">
                  <span>{source.format.toUpperCase()}</span>
                  <Badge
                    variant={
                      source.status === "ready"
                        ? "success"
                        : source.status === "partial"
                          ? "warning"
                          : "error"
                    }
                  >
                    {source.status}
                  </Badge>
                  <span>
                    {source.segmentCount} segments · {source.warningCount} warnings ·{" "}
                    {source.retainedVisualCount} assets · {source.unresolvedVisualCount} unresolved
                  </span>
                </p>
              </div>
              <Button
                variant="secondary"
                aria-label={
                  source.fileName ? `Open ${source.fileName}` : `Open source ${source.id}`
                }
                onClick={() => onOpen(source.id)}
              >
                Open
              </Button>
            </li>
          ))}
        </ul>
      )}
      {(pages.length > 1 || list?.nextCursor) && (
        <div className="flex flex-wrap gap-2">
          {pages.length > 1 && (
            <Button
              variant="secondary"
              onClick={() => {
                setResult(undefined);
                setPages(pages.slice(0, -1));
              }}
            >
              Previous sources
            </Button>
          )}
          {list?.nextCursor && (
            <Button
              variant="secondary"
              onClick={() => {
                setResult(undefined);
                setPages([...pages, list.nextCursor]);
              }}
            >
              More sources
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
