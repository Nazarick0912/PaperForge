import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { Course } from "@paperforge/shared";
import { Button, Dialog, TextField } from "../../components/studio";
import { AddCourse } from "../../components/studio/AddCourse";
import { errorMessage, removeCourse, renameCourse } from "../../lib/workspace";

type Form = { mode: "rename"; course: Course; title: string } | { mode: "delete"; course: Course };

export function CoursesDialog({ courses, close }: { courses: Course[]; close: () => void }) {
  const [adding, setAdding] = useState(false);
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
    if (adding || busy || !restoreAddFocus.current) return;
    restoreAddFocus.current = false;
    addButton.current?.focus();
  }, [adding, busy]);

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
      onClose={() => {
        if (!busy) close();
      }}
    >
      {adding ? (
        <AddCourse
          onAdded={(course) => setNotice(`${course.code} added.`)}
          onCancel={() => {
            restoreAddFocus.current = true;
            setAdding(false);
            setNotice("");
          }}
        />
      ) : (
        <Button
          ref={addButton}
          className="mb-2"
          variant="primary"
          disabled={busy}
          onClick={() => {
            setError("");
            setForm(null);
            trigger.current = null;
            setAdding(true);
          }}
        >
          Add course
        </Button>
      )}
      <p role="status" className="sr-only">
        {notice}
      </p>
      <ul className="divide-y divide-ed-line">
        {courses.map((course) => (
          <li key={course.id} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 wrap-anywhere">
                <strong>{course.code}</strong>
                <span className="ml-2 text-ed-ink-2">{course.title}</span>
              </div>
              <div className="flex gap-1">
                <Button
                  compact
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
                className="mt-2 grid gap-3 rounded-lg border border-ed-line bg-ed-canvas p-3"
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
                    Any sources and drafts assigned to this course will become unassigned.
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
        ))}
      </ul>
      {courses.length === 0 && <p className="text-ed-ink-2">No courses yet.</p>}
    </Dialog>
  );
}
