import { useEntryState } from "../ui/entry";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { ArrowRight, CheckCircle2, ChevronRight, CircleAlert, Upload } from "lucide-react";
import { ExamCover } from "../exam";
import { QuizCover } from "../quiz";
import { SlidesCover } from "../slides";
import { currentDocs, useWorkspace } from "../store";
import type { Doc } from "../types";
import { Button, Metadata, PageHeader, StatusLabel } from "../ui";
import { docTitle, editor, issue, dueDate, needsAttention, size } from "./selectors";
import { Recent, types, defaults } from "./Recent";

const heading = "mb-3 text-xl font-semibold tracking-tight";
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
      <h2 className={heading}>Start something new</h2>
      <div className="divide-y divide-ed-line">
        {actions.map(({ icon: Icon, label, color, hint, path }) => (
          <Link
            key={path}
            to={"/prototype/" + path}
            state={{ fromStudio: true }}
            className="flex min-h-[50px] items-center gap-2 py-2 hover:bg-ed-sunken"
          >
            <Icon className={color} size={18} />
            <span className="font-medium">{label}</span>
            <span className="ml-auto text-right text-[13px] text-ed-ink-3">{hint}</span>
            <ChevronRight className="text-ed-ink-3" size={16} />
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
  return (
    <section className="min-w-0">
      <h2 className={heading}>Pick up where you left off</h2>
      <div className="flex min-h-[200px] overflow-hidden rounded-ed-panel border border-ed-line bg-ed-surface">
        <div className="relative w-[34%] shrink-0 bg-ed-desk">
          <div className="absolute inset-0 grid place-items-center">
            {doc.kind === "slides" ? (
              <SlidesCover doc={doc} className="w-[90%]" />
            ) : doc.kind === "exam" ? (
              <ExamCover doc={doc} className="w-[86%] max-w-[122px]" />
            ) : (
              <QuizCover doc={doc} className="w-[86%] max-w-[122px]" />
            )}
          </div>
        </div>
        <div className="flex min-w-0 flex-col items-start justify-center p-4 sm:px-7">
          <StatusLabel status={doc.status} dirty={dirty} />
          <h3
            className="mt-1 line-clamp-2 text-xl leading-tight font-semibold tracking-tight wrap-anywhere sm:text-[28px]"
            title={docTitle(doc)}
          >
            {docTitle(doc)}
          </h3>
          <Metadata
            className="mt-1 text-[13px] text-ed-ink-2"
            items={[
              doc.courseCode,
              ...size(doc),
              doc.dueOn && <time dateTime={doc.dueOn}>{dueDate(doc.dueOn)}</time>,
            ]}
          />
          {task && <Metadata className="font-medium text-ed-warn" items={task.split("\u00a0· ")} />}
          {!task && doc.status === "draft" && (
            <p className="text-ed-ink-2">
              {dirty ? "Save your changes" : "Review before exporting"}
            </p>
          )}
          <Button className="mt-4" variant="primary" onClick={() => navigate(editor(doc))}>
            Resume <ArrowRight />
          </Button>
        </div>
      </div>
    </section>
  );
}

function Overview({ docs, clear }: { docs: Doc[]; clear: () => void }) {
  const { sources } = useWorkspace();
  const issues = needsAttention(docs, sources);
  const lines = [
    ["Sources", sources.length, "/prototype/sources"],
    [
      "Drafts in progress",
      docs.filter((d) => d.status === "draft").length,
      "/prototype?status=draft",
    ],
    ["Ready to export", docs.filter((d) => d.status === "ready").length, "/prototype?status=ready"],
  ] as const;
  return (
    <div className="contents sm:order-last sm:grid sm:min-w-0 sm:content-start sm:gap-7">
      <section>
        <h2 className={heading}>Needs attention</h2>
        {issues.length ? (
          <ul className="divide-y divide-ed-line">
            {issues.map((item) => (
              <li key={item.to}>
                <Link className="flex items-start gap-2.5 py-3 hover:bg-ed-sunken" to={item.to}>
                  <CircleAlert size={16} className="mt-0.5 text-ed-warn" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium" title={item.title}>
                      {item.title}
                    </div>
                    <Metadata
                      className="mt-0.5 text-[13px] text-ed-ink-2"
                      items={[
                        item.courseCode.trim() || "No course",
                        ...item.note.split("\u00a0· "),
                      ]}
                    />
                  </div>
                  <ChevronRight size={16} className="self-center text-ed-ink-3" />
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
      </section>
      <section className="max-sm:order-2">
        <h2 className={heading}>Workspace</h2>
        <div className="divide-y divide-ed-line">
          {lines.map(([label, n, to]) => (
            <Link
              key={label}
              onClick={clear}
              to={to}
              className="flex min-h-11 items-center gap-2 text-ed-ink-2 hover:bg-ed-sunken"
            >
              {label}
              <span className="ml-auto font-semibold text-ed-ink">{n}</span>
              <ChevronRight size={16} className="text-ed-ink-3" />
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

export function DashboardPage() {
  const workspace = useWorkspace();
  const [params] = useSearchParams();
  const { key } = useLocation();
  const [filters, setFilters] = useEntryState("filters", defaults);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (params.has("status"))
      document
        .getElementById("recent")
        ?.scrollIntoView?.({ block: window.innerWidth < 1024 ? "start" : "nearest" });
  }, [params, key]);
  const docs = currentDocs(workspace).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const hour = now.getHours();
  const greeting = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  return (
    <div className="mx-auto max-w-[1224px] p-4 sm:p-8">
      <PageHeader title={"Good " + greeting + ", Dr Rahman"}>
        <time className="text-ed-ink-2">
          {now.toLocaleDateString("en-GB", {
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
          })}
        </time>
      </PageHeader>
      <div className="mt-6 grid gap-6 min-[1140px]:grid-cols-[minmax(0,2.1fr)_minmax(310px,1fr)] min-[1140px]:gap-x-10">
        {docs[0] ? (
          <Resume doc={docs[0]} />
        ) : (
          <section>
            <h2 className={heading}>Your first draft</h2>
            <p className="mb-4 text-ed-ink-2">
              Choose course material to turn into an exam, quiz or slide deck.
            </p>
            <Link
              className="ed-button ed-primary"
              to={workspace.sources.length ? "/prototype/sources" : "/prototype/sources?upload=1"}
            >
              {workspace.sources.length ? "Choose a source" : "Upload document"}
              <ArrowRight />
            </Link>
          </section>
        )}
        <Start />
        <Overview docs={docs} clear={() => setFilters(defaults)} />
        <div className="min-w-0 max-sm:order-1">
          <Recent filters={filters} onFilter={setFilters} docs={docs} now={now.getTime()} />
        </div>
      </div>
    </div>
  );
}
