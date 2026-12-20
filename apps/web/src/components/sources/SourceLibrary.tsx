import type { SourceList } from "@paperforge/shared";
import { Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { isApiClientError } from "../../lib/api/errors";
import { deleteUploadedPdf, requestSources } from "../../lib/api/sources";
import { ExtractionStatusBadge } from "./ExtractionStatusBadge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";

interface SourceLibraryProps {
  readonly onOpen: (id: string) => void;
  readonly onDeleted?: (id: string) => void;
  readonly draftIds?: readonly string[];
}

export function SourceLibrary({ onOpen, onDeleted, draftIds }: SourceLibraryProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const refreshButton = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<SourceList["sources"][number]>();
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<SourceList | "error">();
  const cursor = pages.at(-1);

  function refresh() {
    setResult(undefined);
    setPages([undefined]);
    setAttempt((value) => value + 1);
  }

  async function confirmDeletion() {
    if (!target || deleting) return;
    setDeleting(true);
    try {
      const { cleanupComplete } = await deleteUploadedPdf(target.id);
      setNotice(
        cleanupComplete
          ? {
              error: false,
              text: `Deleted ${target.fileName ?? "the PDF"} and its extraction from PaperForge.`,
            }
          : {
              error: true,
              text: "Removed the PDF from the library, but some private files could not be erased. Contact the workspace maintainer.",
            },
      );
      onDeleted?.(target.id);
      refresh();
    } catch (error) {
      const status = isApiClientError(error) ? error.status : undefined;
      if (status === 404) {
        onDeleted?.(target.id);
        refresh();
      }
      setNotice({
        error: true,
        text:
          isApiClientError(error) && error.apiCode
            ? error.message
            : "Could not confirm deletion. Refresh the source library and try again.",
      });
    } finally {
      setDeleting(false);
      dialog.current?.close();
      refreshButton.current?.focus();
    }
  }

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
          ref={refreshButton}
          variant="secondary"
          onClick={() => {
            setNotice(undefined);
            refresh();
          }}
        >
          {result === "error" ? "Retry source library" : "Refresh sources"}
        </Button>
      </div>
      {notice && (
        <p
          role={notice.error ? "alert" : "status"}
          className={`wrap-anywhere text-sm ${notice.error ? "text-pf-error" : "text-pf-text"}`}
        >
          {notice.text}
        </p>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        className="m-auto w-[min(28rem,92vw)] space-y-4 rounded-xl bg-pf-surface p-6 text-pf-text shadow-xl backdrop:bg-black/40"
        onCancel={(event) => {
          if (deleting) event.preventDefault();
        }}
        onClose={() => setTarget(undefined)}
      >
        <h3 id={titleId} className="text-lg font-semibold">
          Delete this PDF?
        </h3>
        <p className="wrap-anywhere font-medium">
          {target?.fileName ?? "Uploaded PDF"}{" "}
          <span className="text-sm text-pf-muted">· {target?.id.slice(0, 8)}</span>
        </p>
        <p className="text-sm">
          This permanently removes the uploaded copy and its extracted content from all PaperForge
          modules. Your original file stays on your computer.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={deleting} onClick={() => dialog.current?.close()}>
            Cancel
          </Button>
          <button
            type="button"
            disabled={deleting}
            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
            onClick={() => void confirmDeletion()}
          >
            {deleting ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </dialog>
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
              <div className="min-w-0 flex-1 basis-44">
                <p className="wrap-break-word font-medium">
                  {source.fileName ?? "Filename unavailable"}
                </p>
                <p className="flex flex-wrap items-center gap-2 text-sm text-pf-muted">
                  <span>{source.format.toUpperCase()}</span>
                  <ExtractionStatusBadge status={source.status} />
                  {source.format === "pdf" && <span>{source.id.slice(0, 8)}</span>}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  aria-label={
                    source.fileName ? `Open ${source.fileName}` : `Open source ${source.id}`
                  }
                  onClick={() => onOpen(source.id)}
                >
                  Open
                </Button>
                {source.format === "pdf" &&
                  (draftIds?.some((id) => id.toLowerCase() === source.id.toLowerCase()) ? (
                    <span className="text-sm text-pf-muted">In current draft</span>
                  ) : (
                    <Button
                      variant="ghost"
                      className="text-pf-error hover:bg-red-50"
                      aria-label={`Delete ${source.fileName ?? "PDF"} (${source.id.slice(0, 8)})`}
                      onClick={() => {
                        setNotice(undefined);
                        setTarget(source);
                        dialog.current?.showModal();
                      }}
                    >
                      <Trash2 size={16} aria-hidden="true" /> Delete
                    </Button>
                  ))}
              </div>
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
