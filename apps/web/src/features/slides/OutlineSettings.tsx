import {
  SlideGenerationConfigSchema,
  type SlideGenerationConfig,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import { FileText, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type SubmitEvent } from "react";

import { APP_ROUTES } from "../../app/navigation";
import { SourceInspection } from "../../components/sources/HybridEvidenceView";
import { SourceLibrary } from "../../components/sources/SourceLibrary";
import { SourceSelection } from "../../components/sources/SourceSelection";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { isApiClientError } from "../../lib/api/errors";
import { requestSource } from "../../lib/api/sources";
import { readablePdfSegments } from "./draft-outline";

function pdfPages(source: SourceDocument) {
  const pages = new Map<number, string[]>();
  if (source.format !== "pdf") return pages;
  for (const { id, locator } of readablePdfSegments(source)) {
    if (locator?.kind !== "pdf-page") continue;
    const ids = pages.get(locator.pageNumber);
    if (ids) ids.push(id);
    else pages.set(locator.pageNumber, [id]);
  }
  return pages;
}

export function SourceWarnings({ sources }: { sources: readonly SourceDocument[] }) {
  const sourcesWithWarnings = sources.filter(({ warnings }) => warnings.length > 0);
  if (sourcesWithWarnings.length === 0) return null;

  return (
    <ul className="space-y-2 rounded-lg border border-amber-200 bg-pf-warning-soft p-3 text-sm leading-5 text-amber-950">
      {sourcesWithWarnings.map((source) => (
        <li key={source.id} className="flex items-start gap-2">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-pf-warning" />
          <div className="min-w-0 space-y-1">
            <strong className="font-semibold">{source.fileName}</strong>
            {source.ingestion?.unresolvedVisuals.some(
              (visual) => visual.reasonCode === "VISUAL_PROCESSING_DISABLED",
            ) && (
              <p>
                Visual recovery was disabled during extraction. If diagrams are essential, upload a
                copy with text descriptions or use authorized hybrid extraction when available.
              </p>
            )}
            <WarningDetails warnings={source.warnings} />
            <p>
              Review the extracted material or upload a clearer copy if key details are missing.
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

const warningLabels = {
  OMITTED_VISUAL_CONTENT: "Omitted visual content",
  LAYOUT_UNCERTAIN: "Uncertain layout",
  UNREADABLE_CONTENT: "Unreadable content",
  PROVENANCE_UNAVAILABLE: "Missing location",
  NO_USABLE_TEXT: "No usable text",
  OTHER_LIMITATION: "Other limitations",
};
function WarningDetails({ warnings }: { warnings: SourceDocument["warnings"] }) {
  const codes = [...new Set(warnings.map((warning) => warning.code))];
  return codes.map((code) => {
    const group = warnings.filter((warning) => warning.code === code);
    const messages = group.map(({ message, locator }, index) => {
      const location =
        locator?.kind === "pdf-page"
          ? "Page " + locator.pageNumber
          : locator?.kind === "pptx-slide"
            ? "Slide " + locator.slideNumber
            : locator?.kind === "docx-paragraph"
              ? "Paragraph " + locator.paragraphNumber
              : "";
      return <p key={index}>{location ? location + " · " + message : message}</p>;
    });
    if (group.length === 1) return <div key={code}>{messages}</div>;
    return (
      <details key={code}>
        <summary className="cursor-pointer font-medium">
          {warningLabels[code]} ({group.length})
        </summary>
        <div className="max-h-48 space-y-1 overflow-y-auto">{messages}</div>
      </details>
    );
  });
}

interface OutlineSettingsProps {
  lecture: boolean;
  generator?: { enabled: boolean; freeTier: boolean };
  initialConfig: SlideGenerationConfig | undefined;
  initialServerMock?: boolean;
  initialSourceId?: string;
  sources: readonly SourceDocument[];
  onLoadSource: (source: SourceDocument) => void;
  onCreate: (
    config: SlideGenerationConfig,
    lectureSource?: SourceDocument,
    serverMock?: boolean,
  ) => void;
  onResume: (() => void) | undefined;
}

export function OutlineSettings({
  lecture,
  generator,
  initialConfig,
  initialServerMock,
  initialSourceId,
  sources,
  onLoadSource,
  onCreate,
  onResume,
}: OutlineSettingsProps) {
  const [selectedIds, setSelectedIds] = useState(() => [
    ...new Set(initialConfig?.sourceReferences.map(({ documentId }) => documentId)),
  ]);
  const [pageSelections, setPageSelections] = useState<Record<string, number[]>>(() => {
    const selections: Record<string, number[]> = {};
    for (const source of sources) {
      const refs = initialConfig?.sourceReferences.filter(
        ({ documentId }) => documentId === source.id,
      );
      if (!refs?.length || refs.some(({ segmentId }) => !segmentId)) continue;
      const ids = new Set(refs.map(({ segmentId }) => segmentId));
      selections[source.id] = [...pdfPages(source)].flatMap(([page, segments]) =>
        segments.some((id) => ids.has(id)) ? [page] : [],
      );
    }
    return selections;
  });
  const pagesBySource = new Map(sources.map((source) => [source.id, pdfPages(source)]));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sourceId, setSourceId] = useState(initialSourceId ?? "");
  const [loadingSource, setLoadingSource] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [lectureId, setLectureId] = useState(
    initialConfig?.sourceReferences[0]?.documentId ?? initialSourceId,
  );
  const [lectureResult, setLectureResult] = useState<Awaited<ReturnType<typeof requestSource>>>();
  const lectureSource = lectureResult?.source;
  const [lectureError, setLectureError] = useState("");
  const [lectureAttempt, setLectureAttempt] = useState(0);
  const [lectureReferences, setLectureReferences] = useState<readonly SourceReference[]>(
    initialConfig?.sourceReferences ?? (initialSourceId ? [{ documentId: initialSourceId }] : []),
  );
  const sourceRequest = useRef<AbortController | null>(null);
  useEffect(() => () => sourceRequest.current?.abort(), []);

  useEffect(() => {
    if (!lecture || !lectureId) return;
    const request = new AbortController();
    void requestSource(lectureId, request.signal).then(
      (result) => {
        if (!request.signal.aborted) setLectureResult(result);
      },
      (error: unknown) => {
        if (!request.signal.aborted) {
          setLectureError(isApiClientError(error) ? error.message : "Could not open the source.");
        }
      },
    );
    return () => request.abort();
  }, [lecture, lectureId, lectureAttempt]);

  function openLecture(id: string) {
    if (id === lectureId && !lectureError) return;
    setLectureResult(undefined);
    setLectureError("");
    setLectureReferences([{ documentId: id }]);
    if (id === lectureId) setLectureAttempt((current) => current + 1);
    else setLectureId(id);
    clearError("sourceReferences");
  }

  function clearError(field: string) {
    setErrors((current) => (current[field] ? { ...current, [field]: "" } : current));
  }

  async function loadPdf() {
    if (sourceRequest.current) return;
    const request = new AbortController();
    sourceRequest.current = request;
    setSourceError("");
    setLoadingSource(true);
    try {
      const { source } = await requestSource(sourceId, request.signal);
      if (request.signal.aborted) return;
      if (
        source.format !== "pdf" ||
        source.status === "unusable" ||
        !readablePdfSegments(source).length
      ) {
        setSourceError(
          "Choose a saved PDF with readable text. Image-only PDFs cannot be drafted until text is recovered.",
        );
        return;
      }
      onLoadSource(source);
      setSelectedIds((ids) => (ids.includes(source.id) ? ids : [...ids, source.id]));
      clearError("sourceReferences");
    } catch (error) {
      if (!request.signal.aborted) {
        setSourceError(
          isApiClientError(error) ? error.message : "Could not load the PDF source. Try again.",
        );
      }
    } finally {
      sourceRequest.current = null;
      if (!request.signal.aborted) setLoadingSource(false);
    }
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const title =
      String(values.get("title")).trim() ||
      (generator ? (lectureSource?.fileName.replace(/\.[^.]+$/, "") ?? "") : "");
    const topicFocus = String(values.get("topicFocus")).trim();
    const intendedAudience = String(values.get("intendedAudience")).trim();
    const learningObjectives = String(values.get("learningObjectives"))
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean);
    const targetSlideCount = String(values.get("targetSlideCount")).trim();
    if (!lecture && selectedIds.some((id) => pageSelections[id]?.length === 0)) {
      setErrors({ sourceReferences: "Choose at least one page for each selected PDF." });
      return;
    }
    const sourceReferences = lecture
      ? lectureSource && lectureSource.status !== "unusable"
        ? lectureReferences
        : []
      : selectedIds.flatMap((documentId) => {
          const selection = pageSelections[documentId];
          const pages = pagesBySource.get(documentId);
          if (!selection || !pages || selection.length === pages.size) return [{ documentId }];
          return selection.flatMap((page) =>
            (pages.get(page) ?? []).map((segmentId) => ({ documentId, segmentId })),
          );
        });
    if (generator && lectureSource?.status === "partial" && !values.has("acknowledge")) {
      setErrors({
        sourceReferences: "Review the extraction warnings and confirm use of the available text.",
      });
      return;
    }
    const result = SlideGenerationConfigSchema.safeParse({
      title,
      sourceReferences,
      topicFocus: topicFocus || undefined,
      intendedAudience: intendedAudience || undefined,
      learningObjectives: learningObjectives.length > 0 ? learningObjectives : undefined,
      targetSlideCount: targetSlideCount === "" ? undefined : Number(targetSlideCount),
    });

    if (!result.success) {
      setErrors(
        Object.fromEntries(
          result.error.issues.map(({ path, message }) => [
            String(path[0]),
            path[0] === "sourceReferences" ? "Select at least one source." : message,
          ]),
        ),
      );
      return;
    }

    setErrors({});
    onCreate(result.data, lecture ? lectureSource : undefined, lecture && values.has("serverMock"));
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {lecture ? (
          <div className="min-w-0 space-y-4">
            <p className="text-sm text-pf-muted">
              Upload a PDF, DOCX, or PPTX, then open it below. Review the extracted evidence and
              choose the material to include. The whole document is selected by default.
            </p>
            <SourceLibrary onOpen={openLecture} />
            {lectureId && !lectureResult && !lectureError && (
              <p role="status">Loading lecture source…</p>
            )}
            {lectureError && (
              <p role="alert" className="text-sm text-pf-error">
                {lectureError}
              </p>
            )}
            {lectureSource && (
              <Card className="space-y-3 p-5">
                <h3 className="font-semibold">{lectureSource.fileName}</h3>
                {generator && (
                  <>
                    <SourceWarnings sources={[lectureSource]} />
                    {lectureSource.status === "unusable" ? (
                      <p role="alert">
                        No usable evidence. Upload a readable copy with selectable text.
                      </p>
                    ) : (
                      lectureSource.status === "partial" && (
                        <label key={lectureSource.id} className="flex items-start gap-2 text-sm">
                          <input
                            name="acknowledge"
                            type="checkbox"
                            onChange={() => clearError("sourceReferences")}
                          />
                          I reviewed the extraction gaps. Use the available evidence only.
                        </label>
                      )
                    )}
                  </>
                )}
                <SourceSelection
                  source={lectureSource}
                  purpose="instructional"
                  references={lectureReferences}
                  onChange={(references) => {
                    setLectureReferences(references);
                    clearError("sourceReferences");
                  }}
                />
                <details key={lectureSource.id}>
                  <summary className="cursor-pointer text-sm font-medium text-pf-primary-hover">
                    Review extracted evidence and warnings
                  </summary>
                  <div className="mt-2 max-h-[32rem] overflow-auto">
                    <SourceInspection
                      source={lectureSource}
                      accountingSummary={lectureResult?.accountingSummary}
                    />
                  </div>
                </details>
              </Card>
            )}
            {errors.sourceReferences && (
              <p role="alert" className="text-sm text-pf-error">
                {errors.sourceReferences}
              </p>
            )}
          </div>
        ) : (
          <Card className="min-w-0 space-y-4 p-4 sm:p-5">
            <fieldset
              aria-describedby={errors.sourceReferences ? "slide-source-error" : undefined}
              className="min-w-0"
            >
              <legend className="font-semibold">Source material</legend>
              <p className="mt-1 text-sm text-pf-muted">
                Load a PDF from{" "}
                <a
                  href={APP_ROUTES.ingestion}
                  className="text-pf-primary underline underline-offset-4"
                >
                  PDF ingestion
                </a>{" "}
                or select a sample below. Drafting pulls editable points from the readable text.
              </p>
              <label className="mt-3 block space-y-1.5 text-sm font-medium">
                <span>Saved PDF source ID</span>
                <Input
                  value={sourceId}
                  onChange={(event) => {
                    setSourceId(event.currentTarget.value);
                    setSourceError("");
                  }}
                  disabled={loadingSource}
                  hasError={Boolean(sourceError)}
                  aria-describedby={sourceError ? "slide-pdf-source-error" : undefined}
                />
              </label>
              <Button
                variant="secondary"
                size="sm"
                className="mt-2"
                onClick={loadPdf}
                disabled={loadingSource || !sourceId.trim()}
              >
                {loadingSource ? "Loading PDF…" : "Load PDF"}
              </Button>
              {sourceError && (
                <p id="slide-pdf-source-error" role="alert" className="mt-2 text-sm text-pf-error">
                  {sourceError}
                </p>
              )}
              <div className="mt-3 space-y-2">
                {sources.map((source) => {
                  const pages = [...(pagesBySource.get(source.id)?.keys() ?? [])].sort(
                    (a, b) => a - b,
                  );
                  const selected = selectedIds.includes(source.id);
                  const selection = pageSelections[source.id] ?? pages;
                  return (
                    <div key={source.id}>
                      <label className="flex min-h-12 cursor-pointer items-center gap-2.5 rounded-lg border border-pf-border px-3 py-2.5 text-sm hover:bg-slate-50 has-checked:border-indigo-300 has-checked:bg-pf-primary-soft/55">
                        <input
                          type="checkbox"
                          checked={selected}
                          className="size-4 shrink-0 accent-pf-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
                          onChange={(event) => {
                            const checked = event.currentTarget.checked;
                            setSelectedIds((ids) =>
                              checked ? [...ids, source.id] : ids.filter((id) => id !== source.id),
                            );
                            clearError("sourceReferences");
                          }}
                        />
                        <FileText aria-hidden="true" className="size-4 shrink-0 text-pf-muted" />
                        <span className="min-w-0 flex-1 font-medium wrap-anywhere">
                          {source.fileName}
                        </span>
                        {source.status === "partial" && <Badge variant="warning">Partial</Badge>}
                      </label>
                      {selected && pages.length > 1 && (
                        <details className="mt-1 rounded-lg border border-pf-border px-3 py-2 text-sm">
                          <summary className="cursor-pointer font-medium">
                            Choose pages ({selection.length} of {pages.length} selected)
                          </summary>
                          <fieldset className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                            <legend className="sr-only">Pages in {source.fileName}</legend>
                            {pages.map((page) => (
                              <label
                                key={page}
                                className="flex cursor-pointer items-center gap-1.5"
                              >
                                <input
                                  type="checkbox"
                                  className="size-4 accent-pf-primary"
                                  checked={selection.includes(page)}
                                  onChange={(event) => {
                                    const next = event.currentTarget.checked
                                      ? [...selection, page]
                                      : selection.filter((value) => value !== page);
                                    setPageSelections((current) => ({
                                      ...current,
                                      [source.id]: next,
                                    }));
                                    clearError("sourceReferences");
                                  }}
                                />
                                Page {page}
                              </label>
                            ))}
                          </fieldset>
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>
              {errors.sourceReferences && (
                <p id="slide-source-error" role="alert" className="mt-2 text-sm text-pf-error">
                  {errors.sourceReferences}
                </p>
              )}
            </fieldset>
            <SourceWarnings sources={sources.filter(({ id }) => selectedIds.includes(id))} />
          </Card>
        )}

        <Card className="min-w-0 space-y-4 p-4 sm:p-5">
          <fieldset className="min-w-0 space-y-3">
            <legend className="mb-3 font-semibold">Deck settings</legend>
            {lecture && !generator && (
              <label className="flex items-start gap-2 text-sm">
                <input name="serverMock" type="checkbox" defaultChecked={initialServerMock} />
                <span>
                  Use backend mock
                  <span className="block text-xs text-pf-muted">
                    Test generation with up to 32 selected native-text segments. This runs locally.
                  </span>
                </span>
              </label>
            )}
            <label className="block space-y-1.5 text-sm font-medium">
              <span>Deck title</span>
              <Input
                name="title"
                required={!generator}
                defaultValue={initialConfig?.title}
                placeholder={
                  generator
                    ? "Optional · defaults to the file name"
                    : lecture
                      ? "Enter your lecture title"
                      : "Reading data with confidence"
                }
                hasError={Boolean(errors.title)}
                aria-describedby={errors.title ? "slide-title-error" : undefined}
                onChange={(event) => {
                  if (event.currentTarget.value.trim()) clearError("title");
                }}
              />
            </label>
            {errors.title && (
              <p id="slide-title-error" role="alert" className="text-sm text-pf-error">
                Enter a deck title.
              </p>
            )}
            <div className="space-y-1.5">
              <label className="block space-y-1.5 text-sm font-medium">
                <span>Topic focus</span>
                <Input
                  name="topicFocus"
                  defaultValue={initialConfig?.topicFocus}
                  placeholder="Optional"
                  aria-describedby="slide-topic-hint"
                />
              </label>
              <p id="slide-topic-hint" className="text-xs text-pf-muted">
                Keywords prioritize matching pages and points.
              </p>
            </div>
            <label className="block space-y-1.5 text-sm font-medium">
              <span>Intended audience</span>
              <Input
                name="intendedAudience"
                defaultValue={initialConfig?.intendedAudience}
                placeholder="Optional"
              />
            </label>
            <label className="block space-y-1.5 text-sm font-medium">
              <span>Learning objectives</span>
              <textarea
                name="learningObjectives"
                defaultValue={initialConfig?.learningObjectives?.join("\n")}
                placeholder="Optional, one per line"
                rows={2}
                className="block w-full rounded-lg border border-pf-border bg-pf-surface px-3 py-2 text-sm text-pf-text placeholder:text-pf-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary"
              />
            </label>
            <label className="block space-y-1.5 text-sm font-medium">
              <span>Target slide count</span>
              <Input
                name="targetSlideCount"
                inputMode="numeric"
                defaultValue={initialConfig?.targetSlideCount}
                placeholder="Optional"
                aria-describedby={
                  errors.targetSlideCount ? "slide-count-error" : "slide-count-hint"
                }
                hasError={Boolean(errors.targetSlideCount)}
                onChange={() => clearError("targetSlideCount")}
              />
            </label>
            {errors.targetSlideCount ? (
              <p id="slide-count-error" role="alert" className="text-sm text-pf-error">
                {errors.targetSlideCount}
              </p>
            ) : (
              <p id="slide-count-hint" className="text-xs text-pf-muted">
                {generator
                  ? "Leave blank to let AI choose the slide count."
                  : "A starting point. The final count comes from your edited outline."}
              </p>
            )}
          </fieldset>
        </Card>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {onResume && (
          <Button variant="secondary" onClick={onResume}>
            Resume outline
          </Button>
        )}
        {generator?.enabled && (
          <p className="mr-auto max-w-xl text-sm text-pf-muted">
            PaperForge sends the selected text and deck settings to an external AI service.{" "}
            {generator.freeTier
              ? "The provider may use submissions to improve its services. Avoid confidential material."
              : "Funded requests use the configured AI budget."}
          </p>
        )}
        <Button
          type="submit"
          disabled={
            generator &&
            (!generator.enabled || !lectureSource || lectureSource.status === "unusable")
          }
        >
          {generator ? "Generate deck with AI" : onResume ? "Replace outline" : "Draft outline"}
        </Button>
      </div>
    </form>
  );
}
