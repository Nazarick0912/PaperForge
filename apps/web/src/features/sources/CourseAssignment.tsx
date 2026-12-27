import { useId, useRef, useState, type FormEvent } from "react";
import { BookOpen, ChevronDown, X } from "lucide-react";
import { SOURCE_ASSIGNMENT_LIMIT, type Course } from "@paperforge/shared";
import {
  Button,
  Checkbox,
  Dialog,
  IconButton,
  Popover,
  Select,
  TextField,
} from "../../components/studio";
import { CourseFields, courseCodeError } from "../../components/studio/AddCourse";
import { count } from "../../components/studio/documents";
import {
  createCourse,
  errorMessage,
  getWorkspace,
  sourceTitle,
  updateSource,
  updateSources,
  type Source,
} from "../../lib/workspace";

export type Assignment = { create: boolean; ids: string[] };

export function CourseOnboarding({
  userId,
  sources,
  courses,
  available,
  assignment,
  open,
  close,
  cancel,
}: {
  userId: string | null;
  sources: Source[];
  courses: Course[];
  available: boolean;
  assignment?: Assignment;
  open: (assignment: Assignment) => void;
  close: () => void;
  cancel: () => void;
}) {
  const key = "paperforge:course-introduction-dismissed:" + userId;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const [notice, setNotice] = useState("");
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const unassigned = sources.filter((source) => !source.courseCode);
  const show = available && !dismissed && courses.length === 0 && unassigned.length > 0;

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // The in-memory dismissal still applies.
    }
  }

  return (
    <>
      <p
        ref={noticeRef}
        role="status"
        tabIndex={-1}
        className={notice ? "mt-4 w-fit max-w-full rounded-sm text-sm text-ed-ok" : "sr-only"}
      >
        {notice}
      </p>
      {assignment && (
        <AssignmentForm
          assignment={assignment}
          sources={unassigned}
          courses={courses}
          close={cancel}
          complete={(message) => {
            setNotice(message);
            close();
            requestAnimationFrame(() => noticeRef.current?.focus({ preventScroll: true }));
          }}
        />
      )}
      {show && (
        <section className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-ed-panel border border-ed-line bg-ed-surface px-3 py-3 max-sm:flex-col max-sm:items-start sm:px-4">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <BookOpen size={18} aria-hidden className="mt-0.5 shrink-0 text-ed-accent" />
            <div>
              <h2 className="text-sm font-semibold">Organise your library by course</h2>
              <p className="mt-1 text-sm text-ed-ink-2">
                Keep chapters together so they’re easy to find when you create teaching materials.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 max-sm:ml-[30px]">
            <Button
              compact
              onClick={() => {
                setNotice("");
                open({ create: true, ids: unassigned.map((source) => source.id) });
              }}
            >
              Create a course
            </Button>
            <IconButton compact label="Dismiss course suggestion" onClick={dismiss}>
              <X />
            </IconButton>
          </div>
        </section>
      )}
    </>
  );
}

function AssignmentForm({
  assignment,
  sources,
  courses,
  close,
  complete,
}: {
  assignment: Assignment;
  sources: Source[];
  courses: Course[];
  close: () => void;
  complete: (message: string) => void;
}) {
  const formId = useId();
  const codeInput = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [courseCode, setCourseCode] = useState(courses.length === 1 ? courses[0]!.code : "");
  const [created, setCreated] = useState<Course>();
  const [checked, setChecked] = useState(() => new Set(assignment.ids));
  const [query, setQuery] = useState("");
  const [assigned, setAssigned] = useState(0);
  const [failures, setFailures] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [codeError, setCodeError] = useState<string>();
  const creating = assignment.create && !created;
  const selected = sources.filter((source) => checked.has(source.id));
  const visible = sources.filter((source) =>
    [sourceTitle(source), source.fileName]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const tooMany = selected.length > SOURCE_ASSIGNMENT_LIMIT;
  const canSubmit =
    !tooMany && (creating ? !!code.trim() && !!title.trim() : !!courseCode && selected.length > 0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSubmit) return;
    const form = event.currentTarget;
    const owner = getWorkspace().userId;
    setBusy(true);
    setError("");
    setCodeError(undefined);
    let target = courses.find((course) => course.code === courseCode);
    try {
      if (creating) {
        target = await createCourse({ code: code.trim(), title: title.trim() });
        setCreated(target);
        setCourseCode(target.code);
      } else if (!target) {
        throw new Error("This course is no longer available. Choose another course.");
      }
      if (getWorkspace().userId !== owner || !form.isConnected) return;
      const ids = selected.map((source) => source.id);
      const missed = ids.length ? await updateSources(ids, target.code).catch(() => ids) : [];
      if (getWorkspace().userId !== owner || !form.isConnected) return;
      const saved = assigned + ids.length - missed.length;
      if (missed.length) {
        setQuery("");
        setAssigned(saved);
        setFailures(missed);
        setChecked(new Set(missed));
      } else {
        complete(
          saved ? `${count(saved, "source")} added to ${target.code}.` : `${target.code} created.`,
        );
      }
    } catch (failure) {
      const duplicate = courseCodeError(failure);
      if (duplicate) {
        setCodeError(duplicate);
        codeInput.current?.focus();
      } else setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={creating ? "Create a course" : "Assign sources to a course"}
      onClose={close}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            {failures.length ? "Close" : "Cancel"}
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy || !canSubmit}>
            {busy
              ? "Saving…"
              : failures.length
                ? "Retry assignment"
                : creating
                  ? "Create course"
                  : "Assign sources"}
          </Button>
        </>
      }
    >
      <form id={formId} className="grid gap-4" onSubmit={(event) => void submit(event)}>
        {creating ? (
          <CourseFields
            codeInput={codeInput}
            code={code}
            title={title}
            busy={busy}
            codeError={codeError}
            onCode={(value) => {
              setCode(value);
              setCodeError(undefined);
            }}
            onTitle={setTitle}
          />
        ) : created && courses.some((course) => course.id === created.id) ? (
          <p className="text-sm text-ed-ink-2">
            {created.code} · {created.title}
          </p>
        ) : (
          <div className="max-w-sm">
            <Select
              label="Course"
              value={courseCode}
              onChange={(event) => {
                setCourseCode(event.target.value);
                setAssigned(0);
                setFailures([]);
              }}
              disabled={busy}
              autoFocus
              required
            >
              <option value="">Choose a course</option>
              {courses.map((course) => (
                <option value={course.code} key={course.id}>
                  {course.code} · {course.title}
                </option>
              ))}
            </Select>
          </div>
        )}
        {sources.length > 0 && (
          <fieldset disabled={busy} className="min-w-0">
            <legend className="mb-2 text-sm font-medium">
              Sources to include ({selected.length} selected)
            </legend>
            {sources.length > 6 && (
              <TextField
                type="search"
                aria-label="Find unassigned sources"
                placeholder="Find unassigned sources"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
            <div className="mt-1 max-h-36 divide-y divide-ed-line overflow-y-auto sm:max-h-52">
              {visible.map((source) => (
                <div key={source.id}>
                  <Checkbox
                    className="py-1 text-sm wrap-anywhere"
                    label={sourceTitle(source)}
                    checked={checked.has(source.id)}
                    onChange={(event) => {
                      const next = new Set(checked);
                      if (event.target.checked) next.add(source.id);
                      else next.delete(source.id);
                      setChecked(next);
                    }}
                  />
                  {failures.includes(source.id) && (
                    <p className="pb-1 pl-6 text-[13px] text-ed-danger">
                      Could not assign this source.
                    </p>
                  )}
                </div>
              ))}
              {!visible.length && (
                <p className="py-2 text-sm text-ed-ink-2">No matching sources.</p>
              )}
            </div>
          </fieldset>
        )}
        {tooMany && (
          <p role="alert" className="text-sm text-ed-danger">
            Select up to {SOURCE_ASSIGNMENT_LIMIT} sources at a time.
          </p>
        )}
        {failures.length > 0 && (
          <p role="alert" className="text-sm text-ed-danger">
            {created ? `${created.code} was created. ` : ""}
            {assigned} assigned, {failures.length} could not be assigned. Retry the remaining
            sources.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-ed-danger">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

export function SourceCourse({
  source,
  courses,
  create,
}: {
  source: Source;
  courses: Course[];
  create?: () => void;
}) {
  const label = source.courseCode || "No course";
  const accessible = `Course for ${sourceTitle(source)}`;
  if (!courses.length)
    return create ? (
      <Button
        compact
        variant="ghost"
        className="pr-2 pl-0"
        aria-label={accessible + ", no course, create a course"}
        onClick={create}
      >
        No course <ChevronDown aria-hidden />
      </Button>
    ) : (
      <span className="wrap-anywhere">{label}</span>
    );
  return (
    <Popover
      label={accessible}
      className="w-[min(18rem,calc(100vw-1rem))]"
      trigger={
        <Button
          compact
          variant="ghost"
          className="max-w-full pr-2 pl-0"
          aria-label={accessible + ", " + label}
        >
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden />
        </Button>
      }
    >
      {(close) => <QuickAssignment source={source} courses={courses} close={close} />}
    </Popover>
  );
}

function QuickAssignment({
  source,
  courses,
  close,
}: {
  source: Source;
  courses: Course[];
  close: () => void;
}) {
  const [code, setCode] = useState(source.courseCode ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || code === (source.courseCode ?? "")) return;
    setBusy(true);
    setError("");
    try {
      await updateSource(source.id, { courseCode: code || null });
      close();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="grid gap-3 text-sm" onSubmit={(event) => void save(event)}>
      <Select
        label="Assign to course"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        disabled={busy}
      >
        <option value="">No course</option>
        {source.courseCode && !courses.some((course) => course.code === source.courseCode) && (
          <option value={source.courseCode}>{source.courseCode}</option>
        )}
        {courses.map((course) => (
          <option value={course.code} key={course.id}>
            {course.code} · {course.title}
          </option>
        ))}
      </Select>
      {error && (
        <p role="alert" className="text-ed-danger">
          {error}
        </p>
      )}
      <Button
        compact
        type="submit"
        variant="primary"
        className="justify-self-end"
        disabled={busy || code === (source.courseCode ?? "")}
      >
        {busy ? "Saving…" : "Save assignment"}
      </Button>
    </form>
  );
}
