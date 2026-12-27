import { Metadata } from "../../components/studio/Metadata";
import { useEffect, useState, useId, type FormEvent } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { Course, SourceOverview, SourceRetrieval } from "@paperforge/shared";
import { canCreateFrom, CreateFromSources } from "../../components/studio/CreateFromSources";
import { EducatorEvidence } from "./EducatorEvidence";
import { sourcePosition } from "../../components/studio/scope";
import {
  Button,
  Chip,
  Dialog,
  Drawer,
  FormatBadge,
  Select,
  TextField,
  toastWarning,
} from "../../components/studio";
import { requestSource, type UnconfirmedPlans } from "../../lib/api/sources";
import {
  canUseForStructure,
  deleteSource,
  errorMessage,
  secondarySourceFileName,
  sourceTitle,
  updateSource,
  wasTextOnly,
  type Source,
} from "../../lib/workspace";
import {
  contentLabel,
  readinessLabel,
  readinessHint,
  skippedImages,
  readinessReason,
} from "../../components/studio/sourceStatus";

const VISIBLE_SECTIONS = 8;

function Overview({ overview }: { overview: SourceOverview }) {
  const [expanded, setExpanded] = useState(false);
  const sectionList = useId();
  const { summary, topics, sections } = overview;
  const ai = overview.origin === "ai";
  if (!ai && sections.length === 0) return null;
  return (
    <section aria-label="What this covers" className="grid gap-3">
      <h3 className="text-lg font-semibold">What this covers</h3>
      {ai && <p className="text-sm text-ed-ink-2 wrap-anywhere">{summary}</p>}
      {ai && topics.length > 0 && (
        <ul aria-label="Topics" className="flex flex-wrap gap-1.5">
          {topics.map((topic, index) => (
            <li key={index}>
              <Chip>{topic}</Chip>
            </li>
          ))}
        </ul>
      )}
      {sections.length > 0 && (
        <ol
          id={sectionList}
          className="divide-y divide-ed-line rounded-ed-panel border border-ed-line"
        >
          {(expanded ? sections : sections.slice(0, VISIBLE_SECTIONS)).map((section) => {
            const at = section.location;
            const unit = at && at.unit.charAt(0).toUpperCase() + at.unit.slice(1);
            return (
              <li
                key={section.segmentIds[0]}
                className="grid gap-1 px-3 py-2.5 text-sm wrap-anywhere"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h4 className="min-w-0 font-medium">{section.title}</h4>
                  {at && (
                    <span className="text-[13px] text-ed-ink-2">
                      {at.from === at.to ? `${unit} ${at.from}` : `${unit}s ${at.from} to ${at.to}`}
                    </span>
                  )}
                </div>
                {ai && section.summary && <p className="text-ed-ink-2">{section.summary}</p>}
                {ai && section.keyConcepts.length > 0 && (
                  <p className="text-[13px] text-ed-ink-2">{section.keyConcepts.join(" · ")}</p>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {sections.length > VISIBLE_SECTIONS && (
        <Button
          compact
          className="justify-self-start"
          aria-expanded={expanded}
          aria-controls={sectionList}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show fewer sections" : `Show all ${sections.length} sections`}
        </Button>
      )}
    </section>
  );
}

type EditMode = "metadata" | "delete" | null;
function ExtractedContent({
  detail: { source, overview },
  page,
  suppressReveal,
}: {
  detail: SourceRetrieval;
  page: number;
  suppressReveal: boolean;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(
    () =>
      Number.isInteger(page) &&
      page > 0 &&
      source.segments.some((_, index) => sourcePosition(source, index) === page),
  );
  const [manual, setManual] = useState(false);
  return (
    <div className="grid min-w-0 gap-3">
      <Button
        compact
        variant="ghost"
        className="-ml-[11px] justify-self-start"
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => {
          setManual(true);
          setExpanded(!expanded);
        }}
      >
        {expanded ? "Hide extracted content" : "Show extracted content"}
      </Button>
      <div id={id} hidden={!expanded} className="space-y-4">
        {expanded && (
          <EducatorEvidence
            source={source}
            overview={overview}
            location={page}
            suppressReveal={suppressReveal || manual}
          />
        )}
      </div>
    </div>
  );
}

export function SourceDetails({
  source,
  visualAvailable,
  courses,
  close,
  page,
  previous,
  next,
}: {
  source: Source;
  visualAvailable: boolean;
  courses: Course[];
  close: () => void;
  page: number;
  previous?: () => void;
  next?: () => void;
}) {
  const [detail, setDetail] = useState<SourceRetrieval>();
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<EditMode>(null);
  const [title, setTitle] = useState(sourceTitle(source));
  const [course, setCourse] = useState(source.courseCode ?? "");
  const [initialCourse, setInitialCourse] = useState(source.courseCode ?? "");
  const [category, setCategory] = useState(source.category ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState<UnconfirmedPlans | null>(null);
  const [departure, setDeparture] = useState<(() => void) | null>(null);
  const canCreate = detail && canCreateFrom(detail.source, detail.readiness);
  const readiness = detail?.readiness ?? source.readiness;
  const length = contentLabel(detail?.contentSummary ?? source.contentSummary);
  const gaps = readiness?.reasons.filter((reason) => reason.severity === "gap") ?? [];
  const textOnly =
    wasTextOnly(source.id) ||
    readiness?.reasons.some((reason) => reason.code === "disabled") ||
    (detail && skippedImages(detail.source));
  const notes = readiness?.reasons.filter((reason) => reason.severity === "note") ?? [];
  const fileName = secondarySourceFileName(source);
  const dirty =
    mode === "metadata" &&
    (title.trim() !== sourceTitle(source) ||
      course !== initialCourse ||
      category.trim() !== (source.category ?? ""));

  function confirmNavigation(action: () => void) {
    if (dirty && !busy) setDeparture(() => action);
    return busy || dirty;
  }

  function leave(action: () => void) {
    if (!confirmNavigation(action)) action();
  }

  useEffect(() => {
    const controller = new AbortController();
    let refreshOverview = false;
    let loading = false;
    async function load(initial = false) {
      if (loading || (!initial && !refreshOverview)) return;
      loading = true;
      try {
        const value = await requestSource(source.id, controller.signal);
        if (controller.signal.aborted) return;
        refreshOverview = value.overview?.origin === "structural";
        setDetail(value);
      } catch (e) {
        if (initial && !controller.signal.aborted) setLoadError(errorMessage(e));
      } finally {
        loading = false;
      }
    }
    const onFocus = () => {
      void load();
    };
    void load(true);
    window.addEventListener("focus", onFocus);
    return () => {
      controller.abort();
      window.removeEventListener("focus", onFocus);
    };
  }, [source.id, attempt]);

  function choose(next: EditMode) {
    setError("");
    setMode(next);
    if (next === "metadata") {
      setTitle(sourceTitle(source));
      setCourse(source.courseCode ?? "");
      setInitialCourse(source.courseCode ?? "");
      setCategory(source.category ?? "");
    }
  }
  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "delete") {
        const result = await deleteSource(source.id, unconfirmed?.confirmation);
        if ("unconfirmed" in result) {
          setUnconfirmed(result.unconfirmed);
          return;
        }
        if (!result.cleanupComplete)
          toastWarning("Source removed. Some stored files could not be cleared.");
        close();
      } else {
        await updateSource(source.id, {
          ...(title.trim() !== sourceTitle(source) ? { title: title.trim() } : {}),
          ...(course !== initialCourse ? { courseCode: course || null } : {}),
          ...(category.trim() !== (source.category ?? "")
            ? { category: category.trim() || null }
            : {}),
        });
        setMode(null);
      }
    } catch (failure) {
      setUnconfirmed(null);
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const drawer = (
    <Drawer
      open
      title={sourceTitle(source)}
      onClose={() => leave(close)}
      footer={
        previous || next ? (
          <>
            {previous && (
              <Button disabled={busy} onClick={() => leave(previous)}>
                <ArrowLeft /> Previous source
              </Button>
            )}
            {next && (
              <Button disabled={busy} onClick={() => leave(next)}>
                Next source <ArrowRight />
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      <div className="grid gap-5">
        <div className="flex flex-wrap items-center gap-2 text-sm text-ed-ink-2">
          <FormatBadge format={source.format} />
          <Metadata
            className="min-w-0 flex-1"
            items={[
              source.courseCode || "No course",
              length,
              <span
                key="status"
                className={
                  readiness?.state === "ready"
                    ? "text-ed-ok font-medium"
                    : readiness
                      ? "text-ed-warn font-medium"
                      : ""
                }
              >
                {readinessLabel(readiness)}
              </span>,
              source.category,
            ]}
          />
          {fileName && <span className="basis-full wrap-anywhere">{fileName}</span>}
        </div>
        {readiness?.state === "unusable" ? (
          <p className="rounded-ed-panel border border-ed-line bg-ed-canvas p-3 text-sm text-ed-warn">
            {readinessHint(readiness, visualAvailable && textOnly)}
          </p>
        ) : (
          gaps.length > 0 && (
            <div className="grid gap-2 rounded-ed-panel border border-ed-line bg-ed-canvas p-3 text-sm">
              <ul aria-label="Reading issues" className="list-disc space-y-1 pl-4 text-ed-warn">
                {gaps.map((reason, index) => (
                  <li key={index}>{readinessReason(reason)}</li>
                ))}
              </ul>
              <p className="text-ed-ink-2">
                Check your original document or upload a clearer copy.
              </p>
            </div>
          )
        )}
        {mode === null ? (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => choose("metadata")}>Edit title and course</Button>
            <Button variant="ghost" className="text-ed-danger" onClick={() => choose("delete")}>
              Delete source
            </Button>
          </div>
        ) : (
          <form
            className="grid gap-3 rounded-ed-panel border border-ed-line p-4"
            onSubmit={(event) => void submit(event)}
          >
            {mode === "metadata" ? (
              <>
                <TextField
                  label="Title"
                  autoFocus
                  required
                  maxLength={255}
                  value={title}
                  disabled={busy}
                  onChange={(event) => setTitle(event.target.value)}
                />
                <Select
                  label="Course"
                  value={course}
                  disabled={busy}
                  onChange={(event) => setCourse(event.target.value)}
                >
                  <option value="">No course</option>
                  {course && !courses.some((item) => item.code === course) && (
                    <option>{course}</option>
                  )}
                  {courses.map((item) => (
                    <option key={item.id} value={item.code}>
                      {item.code} · {item.title}
                    </option>
                  ))}
                </Select>
                <TextField
                  label="Category"
                  maxLength={64}
                  value={category}
                  disabled={busy}
                  onChange={(event) => setCategory(event.target.value)}
                />
              </>
            ) : (
              <>
                <h3 className="font-semibold">Delete this source?</h3>
                <p className="text-ed-ink-2">
                  The document and its extracted content will be removed from your library.
                </p>
              </>
            )}
            {error && (
              <p role="alert" className="text-ed-danger wrap-anywhere">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button disabled={busy} onClick={() => choose(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant={mode === "delete" ? "danger" : "primary"}
                disabled={busy || (mode === "metadata" && (!title.trim() || !dirty))}
              >
                {mode === "metadata" ? "Save changes" : "Confirm deletion"}
              </Button>
            </div>
          </form>
        )}
        {canCreate === true && (
          <section className="space-y-2">
            <h3 className="font-semibold">Use this source</h3>
            <CreateFromSources ids={[source.id]} confirmNavigation={confirmNavigation} />
          </section>
        )}
        {canCreate === false && (readiness?.state !== "unusable" || canUseForStructure(source)) && (
          <p className="text-sm text-ed-ink-2">
            This source has no usable teaching material for generating questions or slides.{" "}
            {canUseForStructure(source) &&
              "A table of questions and marks may still provide the exam structure."}
          </p>
        )}
        {loadError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-ed-danger">
              {loadError}
            </p>
            <Button
              onClick={() => {
                setLoadError("");
                setAttempt((n) => n + 1);
              }}
            >
              Retry details
            </Button>
          </div>
        ) : detail ? (
          <>
            {detail.overview && <Overview overview={detail.overview} />}
            {notes.length > 0 && (
              <ul aria-label="Reading notes" className="grid gap-1 text-sm text-ed-ink-2">
                {notes.map((note, index) => (
                  <li key={index}>{readinessReason(note)}</li>
                ))}
              </ul>
            )}
            {(detail.source.segments.length > 0 ||
              !!detail.source.ingestion?.visualAssets.length) && (
              <ExtractedContent
                key={page}
                detail={detail}
                page={page}
                suppressReveal={mode !== null}
              />
            )}
          </>
        ) : (
          <p role="status" className="text-ed-ink-2">
            Loading document details…
          </p>
        )}
      </div>
    </Drawer>
  );

  return (
    <>
      {drawer}
      <Dialog
        open={unconfirmed !== null}
        title="Delete unconfirmed work too?"
        onClose={() => {
          if (!busy) setUnconfirmed(null);
        }}
        footer={
          <>
            <Button disabled={busy} onClick={() => setUnconfirmed(null)}>
              Keep source
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void submit()}>
              Delete source anyway
            </Button>
          </>
        }
      >
        <p role="alert" className="text-ed-ink-2 wrap-anywhere">
          {unconfirmed?.message}
        </p>
      </Dialog>
      <Dialog
        open={departure !== null}
        title={`Discard your changes to “${sourceTitle(source)}”?`}
        onClose={() => setDeparture(null)}
        footer={
          <>
            <Button onClick={() => setDeparture(null)}>Keep editing</Button>
            <Button
              variant="danger"
              onClick={() => {
                setDeparture(null);
                departure?.();
              }}
            >
              Discard changes
            </Button>
          </>
        }
      >
        <p className="text-ed-ink-2">Your unsaved title, course and category edits will be lost.</p>
      </Dialog>
    </>
  );
}
