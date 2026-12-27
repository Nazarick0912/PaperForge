import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import { Search, Upload } from "lucide-react";
import { useSearchParams } from "react-router";
import type { Course } from "@paperforge/shared";
import {
  Button,
  EmptyState,
  FormatBadge,
  PageHeader,
  Select,
  TextField,
} from "../../components/studio";
import {
  secondarySourceFileName,
  sourceTitle,
  useLibrary,
  useWorkspace,
  wasTextOnly,
  type Source,
} from "../../lib/workspace";
import { SourceDetails } from "./SourceDetails";
import { requestSource } from "../../lib/api/sources";
import { requestCapabilities } from "../../lib/api/ingestion";
import { useUpload } from "../../components/studio/Upload";
import { CoursesDialog } from "../../components/studio/CoursesDialog";
import {
  contentLabel,
  readinessHint,
  readinessLabel,
  skippedImages,
} from "../../components/studio/sourceStatus";
import { CourseOnboarding, SourceCourse, type Assignment } from "./CourseAssignment";

const columns = "grid-cols-[minmax(0,1fr)_120px_86px_190px_88px] gap-x-4";

function SourceRow({
  source,
  open,
  selected,
  courses,
  visualAvailable,
  createCourse,
}: {
  source: Source;
  open: () => void;
  selected: boolean;
  courses: Course[];
  visualAvailable: boolean;
  createCourse?: () => void;
}) {
  const title = sourceTitle(source);
  const fileName = secondarySourceFileName(source);
  const date = source.createdAt && new Date(source.createdAt);
  const status = readinessLabel(source.readiness);
  const [skipped, setSkipped] = useState(false);
  const textOnly =
    wasTextOnly(source.id) ||
    source.readiness?.reasons.some((reason) => reason.code === "disabled");
  // Older listings omit the reading mode. Only inspect an empty scan when the advice depends on it.
  const inspect =
    visualAvailable &&
    !textOnly &&
    source.readiness?.state === "unusable" &&
    !source.segmentCount &&
    !source.retainedVisualCount &&
    source.unresolvedVisualCount > 0;
  useEffect(() => {
    if (!inspect) return;
    const controller = new AbortController();
    void requestSource(source.id, controller.signal).then(
      (detail) => {
        if (!controller.signal.aborted) setSkipped(skippedImages(detail.source));
      },
      () => {
        /* The listing still supplies a reason and a general next step. */
      },
    );
    return () => controller.abort();
  }, [inspect, source.id]);
  const reason = readinessHint(source.readiness, visualAvailable && (textOnly || skipped));
  const length = contentLabel(source.contentSummary);
  const statusId = useId();
  return (
    <li
      className={
        "px-3 py-3 sm:px-5 min-[1200px]:grid min-[1200px]:items-center " +
        columns +
        (selected ? " bg-ed-accent-soft" : "")
      }
    >
      <button
        type="button"
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={selected}
        aria-describedby={statusId}
        onClick={open}
        className="flex w-full min-w-0 items-center gap-3 rounded-sm text-left hover:text-ed-accent"
      >
        <FormatBadge format={source.format} />
        <span className="min-w-0">
          <span className="block font-medium wrap-anywhere">{title}</span>
          {fileName && (
            <span className="block truncate text-[13px] text-ed-ink-3" title={fileName}>
              {fileName}
            </span>
          )}
        </span>
      </button>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 pl-[60px] text-[13px] text-ed-ink-2 min-[1200px]:contents">
        <div className="min-w-0 max-w-full">
          <SourceCourse source={source} courses={courses} create={createCourse} />
        </div>
        {length ? (
          <span>{length}</span>
        ) : (
          <span>
            <span aria-hidden>—</span>
            <span className="sr-only">Length unavailable</span>
          </span>
        )}
        <div id={statusId} className={reason ? "min-w-0 max-w-full basis-full" : "min-w-0"}>
          <span
            className={
              "inline-flex items-center gap-1.5 " +
              (source.readiness && status !== "Ready" && !selected ? "text-ed-warn" : "")
            }
          >
            {source.readiness && (
              <span
                aria-hidden
                className={
                  "size-1.5 rounded-full " + (status === "Ready" ? "bg-ed-ok" : "bg-ed-warn")
                }
              />
            )}
            {status}
          </span>
          {reason && (
            <p
              className={
                source.readiness?.state === "unusable" ? "text-ed-ink-2" : "truncate text-ed-ink-2"
              }
              title={reason}
            >
              {reason}
            </p>
          )}
        </div>
        <span className="text-ed-ink-3">
          {date && (
            <time dateTime={source.createdAt ?? undefined} title={date.toLocaleString()}>
              <span className="min-[1200px]:hidden">Added </span>
              {date.toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })}
            </time>
          )}
        </span>
      </div>
    </li>
  );
}

export function SourcesPage() {
  const library = useLibrary("sources");
  const { userId } = useWorkspace();
  const [manageCourses, setManageCourses] = useState(false);
  const [courseFlow, setCourseFlow] = useState<{ userId: string | null; assignment: Assignment }>();
  const courseTrigger = useRef<HTMLButtonElement>(null);
  const assignCourseTrigger = useRef<HTMLButtonElement>(null);
  const manageCoursesTrigger = useRef<HTMLButtonElement>(null);
  const assignment = (courseFlow?.userId === userId && courseFlow.assignment) || undefined;
  function startAssignment(assignment: Assignment) {
    courseTrigger.current =
      document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    setCourseFlow({ userId, assignment });
  }
  const { sources, courses, status } = library;
  const [params, setParams] = useSearchParams();
  const query = params.get("search") ?? "";
  const course = params.get("course") ?? "";
  const unassigned = params.get("unassigned") === "1";
  const format = params.get("format") ?? "";
  const sort = params.get("sort") ?? "newest";
  const upload = params.get("upload") === "1";
  const launch = useUpload();
  const initialCourse = unassigned ? "" : course;
  useLayoutEffect(() => {
    if (!upload) return;
    launch({ initialCourse });
    const next = new URLSearchParams(params);
    next.delete("upload");
    next.delete("open");
    setParams(next, { replace: true });
  }, [upload, launch, initialCourse, params, setParams]);
  const hasUnassigned = sources.some((source) => !source.courseCode);
  useEffect(() => {
    if (!unassigned || hasUnassigned || status !== "ready" || upload) return;
    const next = new URLSearchParams(params);
    next.delete("unassigned");
    setParams(next, { replace: true });
  }, [unassigned, hasUnassigned, status, upload, params, setParams]);
  const hasUnusable = sources.some((source) => source.readiness?.state === "unusable");
  const [visualAvailable, setVisualAvailable] = useState(false);
  useEffect(() => {
    if (!hasUnusable) return;
    const controller = new AbortController();
    void requestCapabilities(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setVisualAvailable(result.hybridAvailable);
      },
      () => {
        if (!controller.signal.aborted) setVisualAvailable(false);
      },
    );
    return () => controller.abort();
  }, [hasUnusable, userId]);
  const open = upload ? null : params.get("open");
  const current = sources.find((source) => source.id === open);
  const codes = [
    ...new Set(
      [...courses.map((item) => item.code), ...sources.map((item) => item.courseCode)].filter(
        Boolean,
      ),
    ),
  ].sort();
  const filtered = sources
    .filter(
      (source) =>
        (unassigned ? !source.courseCode : !course || source.courseCode === course) &&
        (!format || source.format === format) &&
        [sourceTitle(source), source.fileName, source.courseCode]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => {
      if (sort === "title") return sourceTitle(a).localeCompare(sourceTitle(b));
      const compare = (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
      return sort === "oldest" ? compare : -compare;
    });
  const unassignedIds = filtered.filter((source) => !source.courseCode).map((source) => source.id);
  const index = filtered.findIndex((source) => source.id === open);

  function patch(values: Record<string, string>, replace = true) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace });
  }
  function close() {
    patch({ open: "", page: "", upload: "" });
  }
  function openSource(id: string, replace = true) {
    patch({ open: id, page: "", upload: "" }, replace);
  }

  return (
    <div className="mx-auto max-w-[1224px] p-4 sm:p-8">
      <PageHeader title="Source Library">
        <div className="flex flex-wrap gap-2">
          <Button ref={manageCoursesTrigger} onClick={() => setManageCourses(true)}>
            Manage courses
          </Button>
          <Button data-upload-trigger variant="primary" onClick={() => launch({ initialCourse })}>
            <Upload /> Upload document
          </Button>
        </div>
      </PageHeader>
      <CourseOnboarding
        key={userId}
        userId={userId}
        sources={sources}
        courses={courses}
        available={status === "ready" && !library.errors.courses}
        assignment={assignment}
        open={startAssignment}
        close={() => setCourseFlow(undefined)}
        cancel={() => {
          setCourseFlow(undefined);
          requestAnimationFrame(() => {
            const trigger = courseTrigger.current;
            const target = trigger?.isConnected
              ? trigger
              : (assignCourseTrigger.current ?? manageCoursesTrigger.current);
            target?.focus({ preventScroll: true });
          });
        }}
      />
      {status === "loading" && (
        <p role="status" className="mt-4 text-ed-ink-2">
          Loading sources…
        </p>
      )}
      {status === "error" && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-ed-danger">
            {library.error}
          </p>
          <Button onClick={() => void library.reload()}>Retry</Button>
        </div>
      )}
      {sources.length > 0 && (
        <div className="mt-6 mb-4 grid grid-cols-2 gap-2 sm:gap-3 sm:max-xl:grid-cols-3 xl:grid-cols-[minmax(0,1fr)_130px_145px_140px]">
          <div className="relative max-xl:col-span-full">
            <Search
              size={16}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ed-ink-3"
            />
            <TextField
              type="search"
              aria-label="Search sources"
              className="pl-9"
              placeholder="Search titles or files"
              value={query}
              onChange={(e) => patch({ search: e.target.value })}
            />
          </div>
          <Select
            aria-label="Format"
            value={format}
            onChange={(e) => patch({ format: e.target.value })}
          >
            <option value="">All formats</option>
            {["pdf", "docx", "pptx"].map((item) => (
              <option key={item} value={item}>
                {item.toUpperCase()}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Course"
            value={unassigned ? "unassigned" : course ? "code:" + course : ""}
            onChange={(e) =>
              patch({
                course: e.target.value.startsWith("code:") ? e.target.value.slice(5) : "",
                unassigned: e.target.value === "unassigned" ? "1" : "",
              })
            }
          >
            <option value="">All courses</option>
            {hasUnassigned && <option value="unassigned">Unassigned</option>}
            {codes.map((code) => (
              <option key={code} value={"code:" + code}>
                {code}
              </option>
            ))}
          </Select>
          <div className="max-sm:col-span-full">
            <Select
              aria-label="Sort sources"
              value={sort}
              onChange={(e) => patch({ sort: e.target.value === "newest" ? "" : e.target.value })}
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="title">Title (A to Z)</option>
            </Select>
          </div>
        </div>
      )}
      {open && !current && status === "ready" && (
        <div className="my-3 flex items-center justify-between gap-3 text-ed-ink-2" role="status">
          This source is no longer in the library.
          <Button compact onClick={close}>
            Dismiss
          </Button>
        </div>
      )}
      {filtered.length > 0 ? (
        <div className="rounded-ed-panel border border-ed-line bg-ed-surface">
          {courses.length > 0 && unassignedIds.length > 0 && (
            <div className="flex items-center justify-between gap-2 border-b border-ed-line px-3 py-1.5 text-[13px] text-ed-ink-2 sm:px-5">
              <span>
                {unassignedIds.length === 1
                  ? "1 document has no course"
                  : unassignedIds.length + " documents have no course"}
              </span>
              <Button
                ref={assignCourseTrigger}
                compact
                variant="ghost"
                onClick={() =>
                  startAssignment({
                    create: false,
                    ids: unassignedIds,
                  })
                }
              >
                Assign to a course
              </Button>
            </div>
          )}
          <div
            aria-hidden="true"
            className={
              "hidden border-b border-ed-line px-5 py-3 text-[13px] font-medium text-ed-ink-2 min-[1200px]:grid " +
              columns
            }
          >
            <span>Documents ({filtered.length})</span>
            <span>Course</span>
            <span>Length</span>
            <span>Status</span>
            <span>Added</span>
          </div>
          <ul className="divide-y divide-ed-line">
            {filtered.map((source) => (
              <SourceRow
                key={source.id}
                source={source}
                open={() => openSource(source.id, false)}
                selected={source.id === open}
                visualAvailable={visualAvailable}
                courses={courses}
                createCourse={
                  !source.courseCode && !library.loading && !library.errors.courses
                    ? () => startAssignment({ create: true, ids: [source.id] })
                    : undefined
                }
              />
            ))}
          </ul>
        </div>
      ) : sources.length > 0 ? (
        <EmptyState
          title="No matching sources"
          action={
            <Button
              onClick={() =>
                patch({ search: "", course: "", unassigned: "", format: "", sort: "" })
              }
            >
              Clear filters
            </Button>
          }
        >
          Try another title or change a filter.
        </EmptyState>
      ) : status === "ready" ? (
        <EmptyState title="Your library is empty">
          Upload a PDF, DOCX or PPTX to start creating exams, quizzes and slides.
        </EmptyState>
      ) : null}
      {current && (
        <SourceDetails
          key={current.id}
          source={current}
          visualAvailable={visualAvailable}
          courses={courses}
          close={close}
          page={Number(params.get("page"))}
          previous={index > 0 ? () => openSource(filtered[index - 1]!.id) : undefined}
          next={
            index >= 0 && index + 1 < filtered.length
              ? () => openSource(filtered[index + 1]!.id)
              : undefined
          }
        />
      )}
      {manageCourses && <CoursesDialog close={() => setManageCourses(false)} />}
    </div>
  );
}
