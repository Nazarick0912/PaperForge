import { Link, useNavigate } from "react-router";
import {
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Copy,
  Ellipsis,
  FileText,
  FolderOpen,
  Presentation,
  Search,
  Trash2,
} from "lucide-react";
import type { Doc } from "../types";
import { useDuplicate } from "../ui/StudioHub";
import { deleteDoc, useWorkspace } from "../store";
import {
  Button,
  EmptyState,
  IconButton,
  Menu,
  SegmentedControl,
  Select,
  StatusLabel,
  TextField,
} from "../ui";
import { paginate, usePageSize } from "./pagination";
import { docTitle, editor, elapsed, dueDate, size } from "./selectors";

export const types = {
  exam: { name: "Exams", icon: FileText, color: "text-ed-exam" },
  quiz: { name: "Quizzes", icon: ClipboardList, color: "text-ed-quiz" },
  slides: { name: "Slides", icon: Presentation, color: "text-ed-slides" },
};
function DraftRow({ doc, now }: { doc: Doc; now: number }) {
  const duplicate = useDuplicate();
  const navigate = useNavigate();
  const { workingCopies } = useWorkspace();
  const { icon: Icon, color } = types[doc.kind];
  const title = docTitle(doc);
  const details = [doc.courseCode, ...size(doc), doc.dueOn && dueDate(doc.dueOn)]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex items-center gap-1 pr-1.5 hover:bg-ed-canvas">
      <Link
        to={editor(doc)}
        className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 py-2.5 pl-3 lg:h-full lg:grid-cols-[auto_minmax(0,1fr)_106px_78px] lg:py-0 lg:pl-4"
      >
        <Icon size={19} aria-label={types[doc.kind].name} className={color} />
        <div className="col-span-2 min-w-0 lg:col-span-1">
          <div className="truncate font-medium lg:leading-5" title={title}>
            {title}
          </div>
          <div
            className="text-[13px] leading-4 wrap-anywhere text-ed-ink-3 lg:truncate"
            title={details}
          >
            {details}
          </div>
        </div>
        <div className="col-start-2 flex items-center lg:col-auto lg:[&>span]:leading-4">
          <StatusLabel status={doc.status} dirty={!!workingCopies[doc.id]} />
        </div>
        <time
          className="truncate text-right text-[13px] text-ed-ink-3"
          dateTime={doc.updatedAt}
          title={new Date(doc.updatedAt).toLocaleString()}
        >
          {elapsed(doc.updatedAt, now)}
        </time>
      </Link>
      <Menu
        label="Document actions"
        align="end"
        trigger={
          <IconButton label={"Actions for " + title}>
            <Ellipsis />
          </IconButton>
        }
        items={[
          { label: "Open", icon: <FolderOpen />, onSelect: () => navigate(editor(doc)) },
          {
            label: "Duplicate",
            icon: <Copy />,
            onSelect: () => {
              duplicate(doc.id);
            },
          },
          { label: "Delete", danger: true, icon: <Trash2 />, onSelect: () => deleteDoc(doc.id) },
        ]}
      />
    </li>
  );
}

export type Filters = { kind: Doc["kind"] | "all"; query: string };
export type StatusFilter = Doc["status"] | "";
export const defaults: Filters = { kind: "all", query: "" };

export function Recent({
  docs,
  now,
  filters,
  onFilter,
  status,
  onStatus,
  first,
  onPage,
}: {
  docs: Doc[];
  now: number;
  filters: Filters;
  onFilter: (next: Filters) => void;
  status: StatusFilter;
  onStatus: (next: StatusFilter) => void;
  first: number;
  onPage: (next: number) => void;
}) {
  const { kind, query } = filters;
  const matches = docs.filter(
    (doc) =>
      (!status || doc.status === status) &&
      [docTitle(doc), doc.courseCode].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const filtered = matches.filter((d) => kind === "all" || d.kind === kind);
  const { area, pageSize } = usePageSize(3, 5, 3, 10);
  const { page, pageCount, start, end, rows } = paginate(filtered, first, pageSize);
  return (
    <section
      id="recent"
      aria-labelledby="recent-heading"
      className="flex min-w-0 scroll-mt-6 flex-col gap-2 lg:col-start-1 lg:row-start-1 lg:min-h-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 lg:h-9 lg:shrink-0 lg:flex-nowrap max-sm:[&_.ed-segments]:w-full max-sm:[&_button]:flex-1 max-sm:[&_button]:gap-1 max-sm:[&_button]:px-1.5">
        <h2 id="recent-heading" className="text-xl font-semibold tracking-tight lg:text-lg">
          Recent drafts
        </h2>
        <SegmentedControl
          label="Document type"
          value={kind}
          onChange={(kind) => onFilter({ ...filters, kind })}
          options={(["all", "exam", "quiz", "slides"] as const).map((value) => ({
            value,
            label: (
              <>
                {value === "all" ? "All" : types[value].name}{" "}
                <span className="text-ed-ink-3">
                  {value === "all"
                    ? matches.length
                    : matches.filter((doc) => doc.kind === value).length}
                </span>
              </>
            ),
          }))}
        />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,9rem)] gap-2 sm:grid-cols-[minmax(0,1fr)_10rem] lg:shrink-0">
        <div className="relative min-w-0">
          <Search
            size={16}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ed-ink-3"
          />
          <TextField
            type="search"
            aria-label="Search drafts"
            placeholder="Search drafts"
            className="pl-9"
            value={query}
            onChange={(e) => onFilter({ ...filters, query: e.target.value })}
          />
        </div>
        <Select
          aria-label="Document status"
          value={status}
          className="text-[13px]"
          onChange={(e) => onStatus(e.target.value as StatusFilter)}
        >
          <option value="">All statuses</option>
          <option value="draft">Drafts</option>
          <option value="ready">Ready to export</option>
        </Select>
      </div>
      <div className="flex flex-col rounded-ed-panel border border-ed-line bg-ed-surface lg:min-h-0 lg:flex-1">
        <div ref={area} className="grid lg:min-h-0 lg:flex-1">
          {rows.length ? (
            <ul
              className="divide-y divide-ed-line lg:grid lg:min-h-0 lg:grid-rows-(--draft-rows)"
              style={
                { "--draft-rows": `repeat(${pageSize}, minmax(0, 1fr))` } as React.CSSProperties
              }
            >
              {rows.map((doc) => (
                <DraftRow key={doc.id} doc={doc} now={now} />
              ))}
            </ul>
          ) : (
            <div className="place-self-center lg:[&>div]:py-3">
              <EmptyState
                title={docs.length ? "No matching drafts" : "No documents yet"}
                action={
                  docs.length ? (
                    <Button
                      onClick={() => {
                        onFilter(defaults);
                        onStatus("");
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : undefined
                }
              >
                {docs.length
                  ? "Try a different title, course or filter."
                  : "Your exams, quizzes and slides will appear here."}
              </EmptyState>
            </div>
          )}
        </div>
        {rows.length > 0 && (
          <footer className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-t border-ed-line px-3 text-[13px] text-ed-ink-2 lg:px-4">
            <span aria-live="polite">
              {start + 1}–{end} of {filtered.length}
            </span>
            {pageCount > 1 && (
              <div className="flex items-center gap-1.5">
                <span>
                  Page {page + 1} of {pageCount}
                </span>
                <IconButton
                  compact
                  label="Previous page"
                  disabled={page === 0}
                  onClick={() => onPage(start - pageSize)}
                >
                  <ChevronLeft />
                </IconButton>
                <IconButton
                  compact
                  label="Next page"
                  disabled={page + 1 === pageCount}
                  onClick={() => onPage(start + pageSize)}
                >
                  <ChevronRight />
                </IconButton>
              </div>
            )}
          </footer>
        )}
      </div>
    </section>
  );
}
