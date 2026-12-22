import { useState, type FormEvent } from "react";
import type { Course } from "@paperforge/shared";
import { Button, Dialog, TextField } from "../../components/studio";
import { createCourse, errorMessage, removeCourse, renameCourse } from "../../lib/workspace";

type Form =
  | { mode: "create"; code: string; title: string }
  | { mode: "rename"; course: Course; title: string }
  | { mode: "delete"; course: Course };

export function CoursesDialog({ courses, close }: { courses: Course[]; close: () => void }) {
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function choose(next: Form | null) {
    setError("");
    setForm(next);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form || busy) return;
    setBusy(true);
    setError("");
    try {
      if (form.mode === "create") {
        await createCourse({ code: form.code.trim(), title: form.title.trim() });
      } else if (form.mode === "rename") {
        await renameCourse(form.course.id, form.title.trim());
      } else {
        await removeCourse(form.course.id);
      }
      setForm(null);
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
      <ul className="divide-y divide-ed-line">
        {courses.map((course) => (
          <li key={course.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 wrap-anywhere">
              <strong>{course.code}</strong>
              <span className="ml-2 text-ed-ink-2">{course.title}</span>
            </div>
            <div className="flex gap-1">
              <Button
                compact
                aria-label={"Rename " + course.code}
                onClick={() => choose({ mode: "rename", course, title: course.title })}
                disabled={busy}
              >
                Rename
              </Button>
              <Button
                compact
                variant="ghost"
                aria-label={"Delete " + course.code}
                onClick={() => choose({ mode: "delete", course })}
                disabled={busy}
              >
                Delete
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {courses.length === 0 && <p className="text-ed-ink-2">No courses yet.</p>}
      {!form ? (
        <Button
          className="mt-4"
          variant="primary"
          onClick={() => choose({ mode: "create", code: "", title: "" })}
        >
          Add course
        </Button>
      ) : (
        <form
          className="mt-4 grid gap-3 border-t border-ed-line pt-4"
          onSubmit={(event) => void submit(event)}
        >
          <h3 className="font-semibold">
            {form.mode === "create"
              ? "Add course"
              : form.mode === "rename"
                ? "Rename " + form.course.code
                : "Delete " + form.course.code + "?"}
          </h3>
          {form.mode === "create" && (
            <TextField
              label="Course code"
              required
              autoFocus
              maxLength={32}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              disabled={busy}
            />
          )}
          {form.mode === "delete" ? (
            <p className="text-ed-ink-2">
              Any sources and drafts assigned to this course will become unassigned.
            </p>
          ) : (
            <TextField
              label="Course title"
              required
              autoFocus={form.mode === "rename"}
              maxLength={160}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              disabled={busy}
            />
          )}
          {error && (
            <p role="alert" className="text-ed-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => choose(null)} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant={form.mode === "delete" ? "danger" : "primary"}
              disabled={
                busy ||
                (form.mode !== "delete" &&
                  (!form.title.trim() || (form.mode === "create" && !form.code.trim())))
              }
            >
              {form.mode === "delete" ? "Delete course" : "Save course"}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
