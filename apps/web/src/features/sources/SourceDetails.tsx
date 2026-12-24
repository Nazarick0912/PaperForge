import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { Course, SourceRetrieval } from "@paperforge/shared";
import { canCreateFrom, CreateFromSources } from "../../components/studio/CreateFromSources";
import { EducatorEvidence } from "./EducatorEvidence";
import {
  Button,
  Dialog,
  Drawer,
  FormatBadge,
  Select,
  TextField,
  toastWarning,
} from "../../components/studio";
import { requestSource } from "../../lib/api/sources";
import {
  canUseForStructure,
  deleteSource,
  errorMessage,
  sourceTitle,
  updateSource,
  type Source,
} from "../../lib/workspace";
import { sourceStatus } from "../../components/studio/sourceStatus";

type EditMode = "metadata" | "delete" | null;
export function SourceDetails({
  source,
  courses,
  close,
  page,
  previous,
  next,
}: {
  source: Source;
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
  const [category, setCategory] = useState(source.category ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [departure, setDeparture] = useState<(() => void) | null>(null);
  const canCreate = useMemo(
    () => detail && canCreateFrom(detail.source, detail.readiness),
    [detail],
  );
  const dirty =
    mode === "metadata" &&
    (title.trim() !== sourceTitle(source) ||
      course !== (source.courseCode ?? "") ||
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
    void requestSource(source.id, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setDetail(value);
      },
      (e: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(e));
      },
    );
    return () => controller.abort();
  }, [source.id, attempt]);

  function choose(next: EditMode) {
    setError("");
    setMode(next);
    if (next === "metadata") {
      setTitle(sourceTitle(source));
      setCourse(source.courseCode ?? "");
      setCategory(source.category ?? "");
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "delete") {
        const result = await deleteSource(source.id);
        if (!result.cleanupComplete)
          toastWarning("Source removed. Some stored files could not be cleared.");
        close();
      } else {
        await updateSource(source.id, {
          ...(title.trim() !== sourceTitle(source) ? { title: title.trim() } : {}),
          courseCode: course || null,
          ...(category.trim() !== (source.category ?? "")
            ? { category: category.trim() || null }
            : {}),
        });
        setMode(null);
      }
    } catch (failure) {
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
          <span>{source.courseCode || "No course"}</span>
          <span>·</span>
          <span>{sourceStatus(source)}</span>
          {source.category && <span className="wrap-anywhere">· {source.category}</span>}
          {source.fileName && source.fileName !== sourceTitle(source) && (
            <span className="basis-full wrap-anywhere">{source.fileName}</span>
          )}
        </div>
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
              <p role="alert" className="text-ed-danger">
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
        {canCreate === false && (
          <p className="text-sm text-ed-ink-2">
            This source has no selectable text for generating questions or slides.{" "}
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
          <EducatorEvidence source={detail.source} location={page} />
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
