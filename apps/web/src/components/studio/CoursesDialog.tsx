import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { Course } from "@paperforge/shared";
import { Plus } from "lucide-react";
import { Button, TextField } from "./Controls";
import { Dialog } from "./Overlays";
import { AddCourse } from "./AddCourse";
import { count } from "./documents";
import { errorMessage, removeCourse, renameCourse, useLibrary } from "../../lib/workspace";

type Form = { mode: "rename"; course: Course; title: string } | { mode: "delete"; course: Course };

export function CoursesDialog({ close }: { close: () => void }) {
  const { courses, sources, docs, loading, errors } = useLibrary();
  const empty = !loading && !errors.courses && courses.length === 0;
  const [adding, setAdding] = useState<boolean>();
  // Keep the form, and any typed text, when a later reload changes whether the list is empty.
  if (empty && adding === undefined) setAdding(true);
  const showAdd = adding ?? false;
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const confirmation = useRef<HTMLFormElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreAddFocus = useRef(false);
  const deleting = form?.mode === "delete";
  const courseId = form?.course.id;

  useLayoutEffect(() => {
    if (!deleting) return;
    cancelButton.current?.focus({ preventScroll: true });
    confirmation.current?.scrollIntoView?.({ block: "nearest" });
  }, [deleting, courseId]);

  useLayoutEffect(() => {
    if (showAdd || busy || !restoreAddFocus.current) return;
    restoreAddFocus.current = false;
    addButton.current?.focus();
  }, [showAdd, busy]);

  function usage(code: string) {
    const sourceCount = sources.filter((source) => source.courseCode === code).length;
    const draftCount = docs.filter((doc) => doc.courseCode === code).length;
    return {
      sources: loading || errors.sources ? undefined : sourceCount,
      drafts: loading || errors.assessments || errors.slides ? undefined : draftCount,
    };
  }

  function choose(next: Form, button: HTMLButtonElement) {
    if (busy) return;
    setAdding(false);
    setNotice("");
    setError("");
    setForm(next);
    trigger.current = button;
  }

  function cancel() {
    setError("");
    setForm(null);
    trigger.current?.focus();
    trigger.current = null;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form || busy) return;
    setBusy(true);
    setError("");
    try {
      if (form.mode === "rename") {
        await renameCourse(form.course.id, form.title.trim());
      } else {
        await removeCourse(form.course.id);
      }
      setForm(null);
      if (form.mode === "delete") restoreAddFocus.current = true;
      else trigger.current?.focus();
      trigger.current = null;
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title="Manage courses"
      dismissible={!busy}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <p className="mb-4 text-ed-ink-2">
        A course keeps its chapters, exams, quizzes and slides together.
      </p>
      {errors.courses && (
        <p role="alert" className="mb-4 text-ed-danger">
          Could not load courses. {errors.courses}
        </p>
      )}
      {showAdd ? (
        <AddCourse
          onAdded={(course) => {
            setAdding(true);
            setNotice(`${course.code} added.`);
          }}
          onCancel={
            courses.length || errors.courses
              ? () => {
                  restoreAddFocus.current = true;
                  setAdding(false);
                  setNotice("");
                }
              : undefined
          }
        />
      ) : (
        <Button
          ref={addButton}
          className="mb-2"
          disabled={busy}
          onClick={() => {
            setError("");
            setForm(null);
            trigger.current = null;
            setAdding(true);
          }}
        >
          <Plus /> Add course
        </Button>
      )}
      <p role="status" className="sr-only">
        {notice}
      </p>
      <ul className="divide-y divide-ed-line">
        {courses.map((course) => {
          const totals = usage(course.code);
          const usageLabel = [
            totals.sources ? count(totals.sources, "source") : undefined,
            totals.drafts ? count(totals.drafts, "draft") : undefined,
          ]
            .filter(Boolean)
            .join(", ");
          const affected =
            totals.sources === undefined || totals.drafts === undefined
              ? "Any sources and drafts"
              : usageLabel
                ? usageLabel.replace(", ", " and ")
                : undefined;
          return (
            <li key={course.id} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div className="min-w-0 wrap-anywhere">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="rounded-md bg-ed-sunken px-2 py-0.5 text-xs font-semibold text-ed-ink-2">
                      {course.code}
                    </span>
                    <span className="font-medium">{course.title}</span>
                  </div>
                  {(usageLabel || totals.sources === undefined || totals.drafts === undefined) && (
                    <p className="mt-1 text-[13px] text-ed-ink-3">
                      {totals.sources === undefined || totals.drafts === undefined
                        ? loading
                          ? "Loading course contents…"
                          : "Course counts unavailable"
                        : usageLabel}
                    </p>
                  )}
                </div>
                <div className="flex gap-1">
                  <Button
                    compact
                    variant="ghost"
                    aria-label={"Rename " + course.code}
                    onClick={(event) =>
                      choose({ mode: "rename", course, title: course.title }, event.currentTarget)
                    }
                    aria-expanded={form?.mode === "rename" && courseId === course.id}
                    aria-disabled={busy}
                  >
                    Rename
                  </Button>
                  <Button
                    compact
                    variant="ghost"
                    aria-label={"Delete " + course.code}
                    onClick={(event) => choose({ mode: "delete", course }, event.currentTarget)}
                    aria-expanded={deleting && courseId === course.id}
                    aria-disabled={busy}
                  >
                    Delete
                  </Button>
                </div>
              </div>
              {form && course.id === courseId && (
                <form
                  ref={confirmation}
                  className="mt-3 grid gap-3 border-l-2 border-ed-line pl-3"
                  onSubmit={(event) => void submit(event)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" || busy) return;
                    event.preventDefault();
                    cancel();
                  }}
                >
                  <h3 className="font-semibold">
                    {form.mode === "delete" ? `Delete ${course.code}?` : `Rename ${course.code}`}
                  </h3>
                  {form.mode === "delete" ? (
                    <p className="text-ed-ink-2">
                      {affected
                        ? affected + " will become unassigned and stay in your workspace."
                        : "This course has no sources or drafts."}
                    </p>
                  ) : (
                    <TextField
                      label="Course title"
                      required
                      autoFocus
                      maxLength={160}
                      value={form.title}
                      onChange={(event) => setForm({ ...form, title: event.target.value })}
                      readOnly={busy}
                    />
                  )}
                  {error && (
                    <p role="alert" className="text-ed-danger">
                      {error}
                    </p>
                  )}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button ref={cancelButton} onClick={cancel} disabled={busy}>
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      variant={form.mode === "delete" ? "danger" : "primary"}
                      disabled={busy || (form.mode === "rename" && !form.title.trim())}
                    >
                      {form.mode === "delete" ? "Delete course" : "Save course"}
                    </Button>
                  </div>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
