import { useEntryState } from "../ui/entry";
import { useEffect, useState } from "react";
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
import { ExamCover } from "../exam";
import { QuizCover } from "../quiz";
import { SlidesCover } from "../slides";
import { currentDocs, useWorkspace } from "../store";
import type { Doc, Source } from "../types";
import { Button, IconButton, StatusLabel } from "../ui";
import { docTitle, editor, issue, dueDate, needsAttention, size } from "./selectors";
import { Recent, types, defaults, type Filters, type StatusFilter } from "./Recent";
import { paginate, usePageSize } from "./pagination";
import "./dashboard.css";

const heading = "text-xl font-semibold tracking-tight lg:text-lg";
const columns =
  "grid gap-5 lg:grid-cols-[minmax(0,2.1fr)_minmax(240px,1fr)] lg:gap-x-6 min-[1140px]:grid-cols-[minmax(0,2.1fr)_minmax(300px,1fr)]";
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
            to={"/prototype/" + path}
            state={{ fromStudio: true }}
            className="flex min-h-11 items-center gap-2 px-1 hover:bg-ed-sunken"
          >
            <Icon className={color + " shrink-0"} size={18} />
            <span className="font-medium">{label}</span>
            <span className="ml-auto flex items-center gap-2">
              <span className="text-right text-[13px] text-ed-ink-3 lg:max-[1140px]:hidden">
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
  const { workingCopies } = useWorkspace();
  const dirty = !!workingCopies[doc.id];
  const task = issue(doc);
  const details = [doc.courseCode, ...size(doc), doc.dueOn && dueDate(doc.dueOn)]
    .filter(Boolean)
    .join(" · ");
  const hint =
    task ??
    (doc.status === "draft" ? (dirty ? "Save your changes" : "Review before exporting") : "");
  const paperClass = "w-[80%] max-w-[110px] lg:max-w-[104px]";
  return (
    <section className="min-w-0">
      <h2 className={heading + " mb-2"}>Pick up where you left off</h2>
      <div className="flex min-h-[176px] rounded-ed-panel border border-ed-line bg-ed-surface lg:h-44">
        <div className="relative w-[32%] shrink-0 overflow-hidden rounded-l-ed-panel bg-ed-desk">
          <div className="absolute inset-0 grid place-items-center">
            {doc.kind === "slides" ? (
              <SlidesCover doc={doc} className="w-[86%] max-w-[260px]" />
            ) : doc.kind === "exam" ? (
              <ExamCover doc={doc} className={paperClass} />
            ) : (
              <QuizCover doc={doc} className={paperClass} />
            )}
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col items-start justify-center gap-0.5 px-3 py-3 sm:px-5 lg:gap-1 lg:py-2">
          <div className="flex lg:[&>span]:leading-4 lg:[&_span.block]:ml-2 lg:[&_span.block]:inline">
            <StatusLabel status={doc.status} dirty={dirty} />
          </div>
          <h3
            className="line-clamp-2 text-xl leading-tight font-semibold tracking-tight wrap-anywhere lg:text-[22px] lg:leading-[27px]"
            title={docTitle(doc)}
          >
            {docTitle(doc)}
          </h3>
          <p
            className="max-w-full text-[13px] leading-4 wrap-anywhere text-ed-ink-2 lg:truncate"
            title={details}
          >
            {details}
          </p>
          {hint && (
            <p
              className={
                "max-w-full text-[13px] leading-4 wrap-anywhere lg:truncate " +
                (task ? "font-medium text-ed-warn" : "text-ed-ink-2")
              }
              title={hint}
            >
              {hint}
            </p>
          )}
          <Button
            compact
            className="mt-1 lg:mt-2"
            variant="primary"
            onClick={() => navigate(editor(doc))}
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
    { label: "Sources", count: sourceCount, to: "/prototype/sources" },
    {
      label: "Drafts in progress",
      count: docs.filter((doc) => doc.status === "draft").length,
      to: "/prototype?status=draft",
      filter: "draft",
    },
    {
      label: "Ready to export",
      count: docs.filter((doc) => doc.status === "ready").length,
      to: "/prototype?status=ready",
      filter: "ready",
    },
  ];
  // Save the reset on this history entry before the Sources link leaves the dashboard.
  return (
    <div className="grid grid-cols-3 gap-2 lg:flex lg:shrink-0">
      {lines.map(({ label, count, to, filter }) => (
        <Link
          key={to}
          onClick={filter ? clear : () => flushSync(clear)}
          to={to}
          aria-current={status === filter ? "true" : undefined}
          className="group flex min-h-11 items-center gap-x-2 rounded-ed-control border border-ed-line bg-ed-surface px-1.5 py-1.5 text-center text-[13px] leading-tight text-ed-ink-2 hover:bg-ed-sunken aria-[current=true]:bg-ed-accent-soft aria-[current=true]:text-ed-accent max-lg:flex-col lg:min-h-9 lg:justify-center lg:px-2.5"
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
  const [first, setFirst] = useState(0);
  const { area, pageSize } = usePageSize(76, 3, 1, 5);
  const { page, pageCount, start, rows } = paginate(needsAttention(docs, sources), first, pageSize);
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
            <span aria-live="polite">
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
            {rows.map((item) => (
              <li key={item.to} className="lg:h-[76px]">
                <Link
                  className="flex items-center gap-2.5 py-2 hover:bg-ed-sunken lg:h-full lg:py-0"
                  to={item.to}
                >
                  <CircleAlert size={16} className="shrink-0 text-ed-warn" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate leading-5 font-medium" title={item.title}>
                      {item.title}
                    </div>
                    <p
                      className="truncate text-[13px] leading-4 text-ed-ink-3"
                      title={item.courseCode}
                    >
                      {item.courseCode.trim() || "No course"}
                    </p>
                    <p
                      className="line-clamp-2 text-[13px] leading-4 wrap-anywhere text-ed-ink-2"
                      title={item.note}
                    >
                      {item.note}
                    </p>
                  </div>
                  <ChevronRight size={16} className="shrink-0 text-ed-ink-3" />
                </Link>
              </li>
            ))}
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
  const workspace = useWorkspace();
  const [params, setParams] = useSearchParams();
  const { key } = useLocation();
  const rawStatus = params.get("status");
  const status = rawStatus === "draft" || rawStatus === "ready" ? rawStatus : "";
  const [filters, setFilters] = useEntryState("filters", defaults);
  const [firstDraft, setFirstDraft] = useEntryState("firstDraft", 0);
  const [previousStatus, setPreviousStatus] = useState(status);
  const [now, setNow] = useState(() => new Date());
  if (status !== previousStatus) {
    setPreviousStatus(status);
    setFirstDraft(0);
  }

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (status && window.innerWidth < 1024)
      document.getElementById("recent")?.scrollIntoView?.({ block: "start" });
  }, [status, key]);

  function changeFilters(next: Filters) {
    setFirstDraft(0);
    setFilters(next);
  }
  function changeStatus(next: StatusFilter) {
    setFirstDraft(0);
    setParams(next ? { status: next } : {});
  }

  const docs = currentDocs(workspace).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const hour = now.getHours();
  const greeting = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  return (
    <div className="pf-dashboard mx-auto box-border flex max-w-[1224px] flex-col gap-5 px-4 py-5 sm:px-8 lg:h-dvh lg:min-h-[620px]">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-x-2.5 gap-y-0.5 min-[1140px]:flex-row min-[1140px]:flex-wrap min-[1140px]:items-baseline">
          <h1 className="text-[28px] leading-tight font-semibold tracking-tight lg:text-2xl">
            Good {greeting}, Dr Rahman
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
        <Summary
          docs={docs}
          sourceCount={workspace.sources.length}
          status={status}
          clear={() => changeFilters(defaults)}
        />
      </header>
      <div className={columns}>
        {docs[0] ? (
          <Resume doc={docs[0]} />
        ) : (
          <section>
            <h2 className={heading + " mb-2"}>Your first draft</h2>
            <div className="flex flex-col items-start gap-4 lg:h-44">
              <p className="text-ed-ink-2">
                Choose course material to turn into an exam, quiz or slide deck.
              </p>
              <Link
                className="ed-button ed-primary"
                to={workspace.sources.length ? "/prototype/sources" : "/prototype/sources?upload=1"}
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
        <Attention docs={docs} sources={workspace.sources} />
        <Recent
          filters={filters}
          onFilter={changeFilters}
          status={status}
          onStatus={changeStatus}
          first={firstDraft}
          onPage={setFirstDraft}
          docs={docs}
          now={now.getTime()}
        />
      </div>
    </div>
  );
}
