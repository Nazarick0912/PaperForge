import { useEntryState, useEntryScroll } from "../ui/entry";
import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ClipboardList,
  FileText,
  Presentation,
} from "lucide-react";
import { Link, useNavigate } from "react-router";
import { currentDocs, updateSource, useWorkspace } from "../store";
import { Figure } from "../figures";
import type { Source } from "../types";
import {
  Button,
  Drawer,
  EmptyState,
  FormatBadge,
  IconButton,
  Metadata,
  RichTextView,
  StatusLabel,
  Select,
  Tabs,
} from "../ui";
import { SourceMenu } from "./SourceMenu";
import { CoursePicker, otherCourse } from "./CoursePicker";
import { units, kinds } from "./library";

const creations = [
  { label: "Create exam", path: "exams", icon: FileText, color: "text-ed-exam" },
  { label: "Create quiz", path: "quizzes", icon: ClipboardList, color: "text-ed-quiz" },
  { label: "Create slides", path: "slides", icon: Presentation, color: "text-ed-slides" },
];
const pages = (s: Source, page: number) => (s.format === "pptx" ? "Slide " : "Page ") + page;
function Visuals({ source, first }: { source: Source; first?: string }) {
  const visuals = first
    ? [...source.visuals].sort((a, b) => Number(b.id === first) - Number(a.id === first))
    : source.visuals;
  if (!source.visuals.length) return <EmptyState title="No figures or tables found" />;
  return (
    <div className="divide-y divide-ed-line">
      {visuals.map((visual) => (
        <figure key={visual.id} className="py-6">
          <figcaption className="mb-4 flex items-baseline justify-between gap-2">
            <span className="text-base font-semibold">{visual.caption}</span>
            <span className="shrink-0 text-[13px] text-ed-ink-3">{pages(source, visual.page)}</span>
          </figcaption>
          {visual.kind === "figure" ? (
            <div className="rounded-ed-control border border-ed-line bg-ed-canvas p-4">
              <Figure
                id={visual.figureId}
                className="mx-auto block h-auto w-full max-w-80 overflow-visible"
              />
            </div>
          ) : (
            <div className="overflow-x-auto rounded-ed-control border border-ed-line bg-ed-canvas">
              <table className="w-full text-left text-[13px]">
                <thead className="bg-ed-sunken">
                  <tr>
                    {visual.columns.map((column) => (
                      <th scope="col" key={column} className="p-2 font-medium">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visual.rows.map((row, i) => (
                    <tr key={i} className="border-b border-ed-line last:border-0">
                      {row.map((cell, j) => (
                        <td key={j} className="p-2">
                          <RichTextView value={cell} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </figure>
      ))}
    </div>
  );
}
function UsedIn({ source }: { source: Source }) {
  const workspace = useWorkspace();
  const docs = currentDocs(workspace).filter((doc) => doc.sourceIds.includes(source.id));
  if (!docs.length)
    return (
      <EmptyState title="No documents yet">
        Create an exam, quiz or slide deck with this source.
      </EmptyState>
    );
  return (
    <ul className="divide-y divide-ed-line">
      {docs.map((doc) => {
        const path = { exam: "exams", quiz: "quizzes", slides: "slides" }[doc.kind];
        return (
          <li key={doc.id}>
            <Link
              className="flex items-center justify-between gap-2 py-4 hover:bg-ed-canvas"
              to={"/prototype/" + path + "/" + doc.id}
            >
              <span className="min-w-0">
                <Metadata
                  className="text-[13px] text-ed-ink-3"
                  items={[
                    doc.courseCode,
                    { exam: "Exam", quiz: "Quiz", slides: "Slide deck" }[doc.kind],
                  ]}
                />
                <span className="block font-medium wrap-anywhere">
                  {doc.title.trim() || "Untitled"}
                </span>
                <StatusLabel status={doc.status} dirty={!!workspace.workingCopies[doc.id]} />
              </span>
              <ChevronRight size={16} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

type Props = {
  review?: boolean;
  page?: number;
  source: Source;
  close: () => void;
  previous?: Source;
  next?: Source;
  change: (id: string) => void;
};
export function Details({ source, review, page, previous, next, change, close }: Props) {
  const navigate = useNavigate();
  const processing = source.status === "processing";
  const flaggedTable =
    source.status === "check"
      ? source.visuals.find(
          (v) => v.kind === "table" && source.statusNote?.includes(pages(source, v.page)),
        )
      : undefined;
  const [tab, setTab] = useEntryState(
    "tab-" + source.id,
    review && flaggedTable ? "visuals" : "contents",
  );
  const [addingCourse, setAddingCourse] = useState(false);
  const target = useRef<HTMLLIElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const restore = useEntryScroll("drawer-" + source.id + "-" + tab);
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroll = root.current?.parentElement;
    if (!scroll) return;
    scroll.scrollTop = 0;
    if (!target.current || !actions.current) return restore(scroll);

    const top = scroll.getBoundingClientRect().top;
    const toolbar = actions.current.getBoundingClientRect();
    const controlsEnd = toolbar.top - top;
    const preferred = target.current.getBoundingClientRect().top - top - toolbar.height;
    const max = scroll.scrollHeight - scroll.clientHeight;
    if (max >= controlsEnd) scroll.scrollTop = Math.max(controlsEnd, preferred);
    return restore(scroll);
  }, [source.id, tab, page, processing, restore]);
  useEffect(() => {
    function move(e: KeyboardEvent) {
      if (e.target instanceof Element && e.target.closest("select,input,textarea")) return;
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (
        document.querySelector("[role=menu]") ||
        document.querySelectorAll("dialog[open]").length !== 1
      )
        return;
      const target = e.key === "ArrowDown" ? next : e.key === "ArrowUp" ? previous : undefined;
      if (target) {
        e.preventDefault();
        change(target.id);
      }
    }
    document.addEventListener("keydown", move);
    return () => document.removeEventListener("keydown", move);
  }, [previous, next, change]);
  return (
    <Drawer
      open
      onClose={close}
      className="[&>header>h2]:flex-1"
      title={
        <span className="flex items-center gap-1">
          <span
            className="mr-auto line-clamp-2 min-w-0 text-base leading-tight font-medium sm:hidden"
            title={source.title}
          >
            {source.title}
          </span>
          <span className="mr-auto hidden text-base font-medium sm:inline">Source details</span>
          <IconButton
            label="Previous source"
            disabled={!previous}
            onClick={() => previous && change(previous.id)}
          >
            <ArrowUp />
          </IconButton>
          <IconButton label="Next source" disabled={!next} onClick={() => next && change(next.id)}>
            <ArrowDown />
          </IconButton>
          <SourceMenu source={source} afterDelete={close} />
        </span>
      }
    >
      <div ref={root} className="flex items-center gap-3">
        <FormatBadge format={source.format} />
        <div className="min-w-0">
          <p className="truncate text-[13px] text-ed-ink-2" title={source.filename}>
            {source.filename}
          </p>
          <Metadata
            className="text-[13px] text-ed-ink-3"
            items={[units(source), source.sizeLabel]}
          />
        </div>
      </div>
      <h3 className="mt-4 text-xl leading-tight font-semibold tracking-tight wrap-anywhere">
        {source.title}
      </h3>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <CoursePicker
          disabled={processing}
          value={addingCourse ? otherCourse : source.courseCode}
          emptyLabel={source.courseCode ? "No course" : "Add course"}
          onChange={(courseCode) => {
            setAddingCourse(courseCode === otherCourse);
            if (courseCode !== otherCourse) updateSource(source.id, { courseCode });
          }}
        />
        <Select
          aria-label="Document type"
          disabled={processing}
          value={source.kind}
          onChange={(e) => updateSource(source.id, { kind: e.target.value as Source["kind"] })}
        >
          {kinds.map((kind) => (
            <option key={kind}>{kind}</option>
          ))}
        </Select>
      </div>
      {processing ? (
        <p className="mt-5" role="status">
          {source.statusNote}…
        </p>
      ) : (
        <>
          <div
            ref={actions}
            className="sticky -top-4 z-10 bg-ed-surface pt-5 sm:-top-6 max-sm:[&_.ed-tabs_button]:px-2 [&_.ed-tabs]:w-full max-sm:[&_.ed-tabs_button]:text-[13px]"
          >
            <div className="mb-4 grid grid-cols-3 gap-2">
              {creations.map(({ label, path, icon: Icon, color }) => (
                <Button
                  className="px-1 text-[13px] sm:text-sm"
                  key={path}
                  onClick={() =>
                    navigate(
                      "/prototype/" + path + "/new?source=" + encodeURIComponent(source.id),
                      { state: { fromStudio: true } },
                    )
                  }
                >
                  <Icon className={"hidden sm:block " + color} />
                  {label}
                </Button>
              ))}
            </div>
            <Tabs
              label="Source information"
              value={tab}
              onChange={setTab}
              options={[
                { value: "contents", label: "Contents" },
                { value: "visuals", label: "Figures and tables" },
                { value: "usage", label: "Used in" },
              ]}
            />
          </div>
          {source.status === "check" && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-ed-control bg-ed-warn-soft p-3 text-[13px]">
              <p className="w-full">{source.statusNote}</p>
              {flaggedTable && tab !== "visuals" && (
                <Button compact onClick={() => setTab("visuals")}>
                  View table
                </Button>
              )}
              <Button
                compact
                onClick={() => updateSource(source.id, { status: "ready", statusNote: undefined })}
              >
                Mark as checked
              </Button>
            </div>
          )}
          {tab === "contents" ? (
            <ol className="divide-y divide-ed-line">
              {source.sections.map((section) => (
                <li
                  key={section.id}
                  ref={section.page === page ? target : null}
                  className={
                    "py-5 " +
                    (section.page === page ? "-mx-3 rounded-ed-control bg-ed-accent-soft px-3" : "")
                  }
                >
                  <div className="mb-1.5 flex items-baseline justify-between gap-2">
                    <h4 className="text-base font-semibold">{section.heading}</h4>
                    <span className="shrink-0 text-[13px] text-ed-ink-3">
                      {pages(source, section.page)}
                    </span>
                  </div>
                  <RichTextView
                    className="block overflow-x-auto leading-relaxed text-ed-ink-2"
                    value={section.excerpt}
                  />
                </li>
              ))}
            </ol>
          ) : tab === "visuals" ? (
            <Visuals source={source} first={flaggedTable?.id} />
          ) : (
            <UsedIn source={source} />
          )}
        </>
      )}
    </Drawer>
  );
}
