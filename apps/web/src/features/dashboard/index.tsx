import { useAuth } from "../auth";
import { useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Upload,
} from "lucide-react";
import {
  sourceTitle,
  pendingCount,
  useLibrary,
  useWorkspace,
  type DocSummary as Doc,
  type Source,
} from "../../lib/workspace";
import { Button, IconButton, StatusLabel, useEntryState } from "../../components/studio";
import { docTitle, editor, size } from "../../components/studio/documents";
import { CoursesDialog } from "./CoursesDialog";
import { Recent, types, defaults, type Filters, type StatusFilter } from "./Recent";
import { desktopQuery, paginate, usePageSize } from "./pagination";
import "./dashboard.css";

const heading = "text-xl font-semibold tracking-tight lg:text-lg";
const columns = "grid gap-5 lg:grid-cols-[minmax(0,2.1fr)_minmax(14rem,1fr)] lg:gap-x-6";
const actions = [
  { ...types.exam, label: "New exam", hint: "Build a question paper", path: "exams/new" },
  { ...types.quiz, label: "New quiz", hint: "Set a knowledge check", path: "quizzes/new" },
  { ...types.slides, label: "New slides", hint: "Plan a lecture", path: "slides/new" },
  {
    icon: Upload,
    color: "text-ed-accent",
    label: "Upload source",
    hint: "Add course material",
    path: "sources?upload=1",
  },
];

function Start() {
  return (
    <section>
      <h2 className={heading + " mb-2"}>Start something new</h2>
      <div className="divide-y divide-ed-line">
        {actions.map(({ icon: Icon, label, color, hint, path }) => (
          <Link
            key={path}
            to={"/" + path}
            state={{ fromStudio: true }}
            className="flex min-h-11 items-center gap-2 px-1 hover:bg-ed-sunken"
          >
            <Icon className={color + " shrink-0"} size={18} />
            <span className="font-medium">{label}</span>
            <span className="ml-auto flex items-center gap-2">
              <span className="text-right text-[13px] text-ed-ink-3 lg:max-[71.25rem]:hidden">
                {hint}
              </span>
              <ChevronRight className="shrink-0 text-ed-ink-3" size={16} />
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Resume({ doc }: { doc: Doc }) {
  const navigate = useNavigate();
  const state = useWorkspace();
  const dirty = !!state.workingCopies[doc.id];
  const { icon: Icon, color, name } = types[doc.kind];
  const details = [doc.courseCode, ...size(doc)].filter(Boolean).join(" · ");
  return (
    <section className="min-w-0">
      <h2 className={heading + " mb-2"}>Pick up where you left off</h2>
      <div className="flex min-h-40 overflow-hidden rounded-ed-panel border border-ed-line bg-ed-surface lg:h-44">
        <div className="relative w-[34%] shrink-0 bg-ed-desk">
          <div className="absolute inset-0 grid place-items-center">
            <div
              aria-hidden="true"
              className={`grid w-[86%] content-center gap-0.5 overflow-hidden rounded-ed-paper border border-ed-line bg-ed-surface p-1.5 shadow-ed-paper sm:gap-1 sm:p-3 ${doc.kind === "slides" ? "aspect-[4/3] max-w-[10rem]" : "aspect-[4/5] max-w-[6.5rem]"}`}
            >
              <Icon size={18} className={color + " max-sm:size-3.5"} />
              <span className="truncate text-[10px] leading-3 font-medium text-ed-ink-3 sm:leading-normal">
                {doc.courseCode || name}
              </span>
              <strong
                className={`line-clamp-2 text-xs leading-3 wrap-anywhere sm:leading-tight ${doc.kind === "slides" ? "sm:line-clamp-1" : ""}`}
              >
                {docTitle(doc)}
              </strong>
              <span className="hidden text-[10px] text-ed-ink-2 sm:block">
                {size(doc).join(" · ")}
              </span>
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col items-start justify-center p-3 sm:px-5 lg:py-2">
          <StatusLabel status={doc.status} dirty={dirty} pending={pendingCount(state, doc.id)} />
          <h3
            className="mt-1 line-clamp-2 shrink-0 text-xl leading-tight font-semibold tracking-tight wrap-anywhere sm:text-2xl"
            title={docTitle(doc)}
          >
            {docTitle(doc)}
          </h3>
          <p className="mt-1 max-w-full truncate text-[13px] text-ed-ink-2" title={details}>
            {details}
          </p>
          <Button
            compact
            className="mt-2"
            variant="primary"
            onClick={() => navigate(editor(doc), { state: { fromStudio: true } })}
          >
            Resume <ArrowRight />
          </Button>
        </div>
      </div>
    </section>
  );
}

function Summary({
  docs,
  sourceCount,
  status,
  clear,
}: {
  docs: Doc[];
  sourceCount: number;
  status: StatusFilter;
  clear: () => void;
}) {
  const lines = [
    { label: "Sources", count: sourceCount, to: "/sources" },
    {
      label: "Drafts in progress",
      count: docs.filter((doc) => doc.status === "draft").length,
      to: "?status=draft",
      filter: "draft",
    },
    {
      label: "Ready to export",
      count: docs.filter((doc) => doc.status === "ready").length,
      to: "?status=ready",
      filter: "ready",
    },
  ];
  // Save the reset on this history entry before the Sources link leaves the dashboard.
  return (
    <div className="grid grid-cols-3 gap-2 lg:flex">
      {lines.map(({ label, count, to, filter }) => (
        <Link
          key={to}
          onClick={(event) => {
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.altKey ||
              event.ctrlKey ||
              event.shiftKey
            )
              return;
            if (filter) clear();
            else flushSync(clear);
          }}
          to={to}
          aria-current={status === filter ? "true" : undefined}
          className="group flex min-h-11 items-center gap-x-2 rounded-ed-control border border-ed-line bg-ed-surface px-1.5 py-1.5 text-center text-[13px] leading-tight text-ed-ink-2 hover:bg-ed-sunken aria-[current=true]:bg-ed-accent-soft aria-[current=true]:text-ed-accent max-lg:flex-col lg:min-h-9 lg:justify-center lg:px-2"
        >
          <span>{label}</span>
          <span className="font-semibold text-ed-ink group-aria-[current=true]:text-ed-accent max-lg:order-first">
            {count}
          </span>
        </Link>
      ))}
    </div>
  );
}

function Attention({ docs, sources }: { docs: Doc[]; sources: Source[] }) {
  const state = useWorkspace();
  const { workingCopies } = state;
  const issues = [
    ...docs
      .filter((doc) => workingCopies[doc.id] || pendingCount(state, doc.id))
      .map((doc) => ({
        to: editor(doc),
        title: docTitle(workingCopies[doc.id] ?? doc),
        courseCode: doc.courseCode,
        note: pendingCount(state, doc.id) ? "Suggestion waiting" : "Unsaved changes",
      })),
    ...sources
      .filter(
        (s) =>
          s.status !== "ready" ||
          s.warningCount > 0 ||
          s.unresolvedVisualCount > 0 ||
          !s.segmentCount,
      )
      .map((source) => ({
        to: "/sources?open=" + encodeURIComponent(source.id),
        title: sourceTitle(source),
        courseCode: source.courseCode ?? "",
        note:
          source.status === "unusable" || !source.segmentCount
            ? "No usable content"
            : "Needs check",
      })),
  ];
  const [first, setFirst] = useEntryState("firstIssue", 0);
  const { area, pageSize } = usePageSize(3.25, 3);
  const { page, pageCount, start, end, rows } = paginate(issues, first, pageSize);
  useLayoutEffect(() => {
    if (end > 0 && first >= issues.length) setFirst(start);
  }, [end, first, issues.length, setFirst, start]);
  return (
    <section
      aria-labelledby="attention-heading"
      className="flex min-w-0 flex-col gap-2 lg:col-start-2 lg:row-start-1 lg:min-h-0"
    >
      <div className="flex min-h-11 shrink-0 items-center justify-between gap-2 lg:h-9 lg:min-h-0">
        <h2 className={heading} id="attention-heading">
          Needs attention
        </h2>
        {pageCount > 1 && (
          <div className="flex shrink-0 items-center gap-0.5 text-[13px] text-ed-ink-2">
            <span aria-live="polite" className="sr-only">
              {start + 1}–{end} of {issues.length}
            </span>
            <span>
              {page + 1} / {pageCount}
            </span>
            <IconButton
              compact
              label="Previous issues"
              disabled={page === 0}
              onClick={() => setFirst(start - pageSize)}
            >
              <ChevronLeft />
            </IconButton>
            <IconButton
              compact
              label="Next issues"
              disabled={page + 1 === pageCount}
              onClick={() => setFirst(start + pageSize)}
            >
              <ChevronRight />
            </IconButton>
          </div>
        )}
      </div>
      <div ref={area} className="lg:min-h-0 lg:flex-1">
        {rows.length ? (
          <ul className="divide-y divide-ed-line">
            {rows.map((item) => {
              const details = (item.courseCode.trim() || "No course") + " · " + item.note;
              return (
                <li key={item.to} className="lg:h-13">
                  <Link
                    className="flex items-center gap-2.5 py-2 hover:bg-ed-sunken lg:h-full lg:py-0"
                    to={item.to}
                    state={{ fromStudio: true }}
                  >
                    <CircleAlert size={16} className="shrink-0 text-ed-warn" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate leading-5 font-medium" title={item.title}>
                        {item.title}
                      </div>
                      <p className="truncate text-[13px] leading-4 text-ed-ink-2" title={details}>
                        {details}
                      </p>
                    </div>
                    <ChevronRight size={16} className="shrink-0 text-ed-ink-3" />
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="flex items-center gap-2 text-ed-ink-2">
            <CheckCircle2 size={17} className="text-ed-ok" />
            Nothing needs attention.
          </p>
        )}
      </div>
    </section>
  );
}

export function DashboardPage() {
  const workspace = useLibrary();
  const { user } = useAuth();
  const [showCourses, setShowCourses] = useState(false);
  const [params, setParams] = useSearchParams();
  const { key } = useLocation();
  const rawStatus = params.get("status");
  const status = rawStatus === "draft" || rawStatus === "ready" ? rawStatus : "";
  const [filters, setFilters] = useEntryState("filters", defaults);
  const [firstDraft, setFirstDraft] = useEntryState("firstDraft", 0);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (
      status &&
      workspace.status !== "loading" &&
      window.matchMedia?.(desktopQuery).matches === false
    )
      document.getElementById("recent")?.scrollIntoView?.({ block: "start" });
  }, [status, key, workspace.status]);

  function changeFilters(next: Filters) {
    setFirstDraft(0);
    setFilters(next);
  }
  function changeStatus(next: StatusFilter) {
    setFirstDraft(0);
    if (next !== status) {
      setParams((previous) => {
        const updated = new URLSearchParams(previous);
        if (next) updated.set("status", next);
        else updated.delete("status");
        return updated;
      });
    }
  }

  const docs = [...workspace.docs].sort((a, b) =>
    (b.updatedAt ?? b.createdAt ?? "").localeCompare(a.updatedAt ?? a.createdAt ?? ""),
  );
  const hour = now.getHours();
  const greeting =
    "Good " +
    (hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening") +
    (user?.displayName ? ", " + user.displayName : "");
  return (
    <div className="pf-dashboard mx-auto flex max-w-[76.5rem] flex-col gap-4 px-4 py-4 sm:px-6 lg:h-dvh lg:min-h-[32rem]">
      <header className="flex min-w-0 shrink-0 flex-col gap-x-3 gap-y-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl leading-8 font-semibold tracking-tight" title={greeting}>
            {greeting}
          </h1>
          <time className="text-[13px] text-ed-ink-2">
            {now.toLocaleDateString("en-GB", {
              weekday: "long",
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
          </time>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center lg:shrink-0">
          <Summary
            docs={docs}
            sourceCount={workspace.sources.length}
            status={status}
            clear={() => changeFilters(defaults)}
          />
          <Button compact className="self-start sm:self-auto" onClick={() => setShowCourses(true)}>
            Manage courses
          </Button>
        </div>
      </header>
      {showCourses && (
        <CoursesDialog courses={workspace.courses} close={() => setShowCourses(false)} />
      )}
      {workspace.status === "loading" && (
        <p className="text-ed-ink-2" role="status">
          Loading workspace…
        </p>
      )}
      {workspace.status === "error" && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-ed-danger">
            {workspace.error}
          </p>
          <Button onClick={() => void workspace.reload()}>Retry</Button>
        </div>
      )}
      {(workspace.status !== "loading" || docs.length > 0) && (
        <>
          <div className={columns + " shrink-0"}>
            {docs[0] ? (
              <Resume doc={docs[0]} />
            ) : (
              <section>
                <h2 className={heading + " mb-2"}>Your first draft</h2>
                <div className="flex flex-col items-start gap-4">
                  <p className="text-ed-ink-2">
                    Choose course material to turn into an exam, quiz or slide deck.
                  </p>
                  <Link
                    className="ed-button ed-primary"
                    to={workspace.sources.length ? "/sources" : "/sources?upload=1"}
                  >
                    {workspace.sources.length ? "Choose a source" : "Upload document"}
                    <ArrowRight />
                  </Link>
                </div>
              </section>
            )}
            <Start />
          </div>
          <div className={columns + " lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)]"}>
            <Recent
              filters={filters}
              onFilter={changeFilters}
              status={status}
              onStatus={changeStatus}
              first={firstDraft}
              onPage={setFirstDraft}
              docs={docs}
              courses={workspace.courses}
              now={now.getTime()}
            />
            <Attention docs={docs} sources={workspace.sources} />
          </div>
        </>
      )}
    </div>
  );
}
