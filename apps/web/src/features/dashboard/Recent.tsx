import { useLayoutEffect, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  FolderOpen,
  Search,
  Trash2,
} from "lucide-react";
import type { Course } from "@paperforge/shared";
import {
  deleteDoc,
  errorMessage,
  pendingCount,
  useWorkspace,
  type DocSummary as Doc,
} from "../../lib/workspace";
import {
  Button,
  ConfirmDialog,
  useDuplicate,
  toastWarning,
  EmptyState,
  IconButton,
  Menu,
  SegmentedControl,
  Select,
  StatusLabel,
  TextField,
} from "../../components/studio";
import {
  moduleIcons,
  deletionWarning,
  docTitle,
  editor,
  elapsed,
  size,
} from "../../components/studio/documents";

import { compactLimit, paginate, usePageSize } from "./pagination";

export const types = {
  exam: { name: "Exams", icon: moduleIcons.exam, color: "text-ed-exam" },
  quiz: { name: "Quizzes", icon: moduleIcons.quiz, color: "text-ed-quiz" },
  slides: { name: "Slides", icon: moduleIcons.slides, color: "text-ed-slides" },
};
function DraftRow({ doc, now }: { doc: Doc; now: number }) {
  const duplicate = useDuplicate();
  const navigate = useNavigate();
  const state = useWorkspace();
  const { icon: Icon, color } = types[doc.kind];
  const title = docTitle(doc);
  const details = [doc.courseCode, ...size(doc)].filter(Boolean).join(" · ");
  const timestamp = doc.updatedAt ?? doc.createdAt;
  const [confirm, setConfirm] = useState(false);
  return (
    <li className="flex items-center gap-1 pr-1.5 hover:bg-ed-canvas sm:pr-3">
      <Link
        to={editor(doc)}
        state={{ fromStudio: true }}
        className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 py-2 pl-3 sm:pl-4 lg:gap-y-0 lg:py-0"
      >
        <Icon size={19} aria-label={types[doc.kind].name} className={color + " lg:row-span-2"} />
        <div className="col-span-2 min-w-0 lg:col-span-1 lg:row-span-2 lg:leading-5">
          <div className="truncate font-medium" title={title}>
            {title}
          </div>
          <p className="truncate text-[13px] leading-4 text-ed-ink-3" title={details}>
            {details}
          </p>
        </div>
        <div className="col-start-2 lg:col-start-3 lg:text-right">
          <StatusLabel
            status={doc.status}
            dirty={!!state.workingCopies[doc.id]}
            pending={pendingCount(state, doc.id)}
          />
        </div>
        {timestamp && (
          <time
            className="text-right text-[13px] leading-4 text-ed-ink-3 lg:col-start-3"
            dateTime={timestamp}
            title={new Date(timestamp).toLocaleString()}
          >
            {elapsed(timestamp, now)}
          </time>
        )}
      </Link>
      <Menu
        label="Document actions"
        align="end"
        trigger={
          <IconButton compact label={"Actions for " + title}>
            <Ellipsis />
          </IconButton>
        }
        items={[
          {
            label: "Open",
            icon: <FolderOpen />,
            onSelect: () => navigate(editor(doc), { state: { fromStudio: true } }),
          },
          {
            label: "Duplicate",
            icon: <Copy />,
            onSelect: () => {
              duplicate(doc.id);
            },
          },
          { label: "Delete", danger: true, icon: <Trash2 />, onSelect: () => setConfirm(true) },
        ]}
      />
      <ConfirmDialog
        open={confirm}
        title={"Delete " + title + "?"}
        onClose={() => setConfirm(false)}
        onConfirm={() =>
          void deleteDoc(doc.id).catch((e: unknown) => toastWarning(errorMessage(e)))
        }
      >
        {deletionWarning(doc)}
      </ConfirmDialog>
    </li>
  );
}
export type Filters = { kind: Doc["kind"] | "all"; query: string; course: string };
export type StatusFilter = Doc["status"] | "";
export const defaults: Filters = { kind: "all", query: "", course: "" };

export function Recent({
  docs,
  courses,
  now,
  filters,
  onFilter,
  status,
  onStatus,
  first,
  onPage,
}: {
  docs: Doc[];
  courses: Course[];
  now: number;
  filters: Filters;
  onFilter: (next: Filters) => void;
  status: StatusFilter;
  onStatus: (next: StatusFilter) => void;
  first: number;
  onPage: (next: number) => void;
}) {
  const { kind, query, course } = filters;
  const compact = docs.length <= compactLimit;
  const showFilters = !compact || !!status || kind !== "all" || !!course || !!query;
  const codes = [
    ...new Set(
      [...courses.map((item) => item.code), ...docs.map((doc) => doc.courseCode)].filter(Boolean),
    ),
  ].sort();
  const matches = docs.filter(
    (doc) =>
      (!status || doc.status === status) &&
      (!course || doc.courseCode === course) &&
      [docTitle(doc), doc.courseCode].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const filtered = matches.filter((d) => kind === "all" || d.kind === kind);
  const { area, pageSize } = usePageSize(3.25, compactLimit, !compact);
  const { page, pageCount, start, end, rows } = paginate(filtered, first, pageSize);
  useLayoutEffect(() => {
    if (end > 0 && first >= filtered.length) onPage(start);
  }, [end, filtered.length, first, onPage, start]);
  return (
    <section
      id="recent"
      aria-labelledby="recent-heading"
      className="flex min-w-0 scroll-mt-6 flex-col gap-2 lg:col-start-1 lg:row-start-1 lg:min-h-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 lg:min-h-9 lg:shrink-0 lg:flex-nowrap max-sm:[&_.ed-segments]:w-full max-sm:[&_button]:flex-1 max-sm:[&_button]:gap-1 max-sm:[&_button]:px-1.5">
        <h2 id="recent-heading" className="text-xl font-semibold tracking-tight lg:text-lg">
          Recent drafts
        </h2>
        {showFilters && (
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
        )}
      </div>
      {showFilters && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,9.25rem)_minmax(0,7.5rem)] lg:shrink-0">
          <div className="relative col-span-2 min-w-0 sm:col-span-1">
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
            className="min-w-0 text-[13px]"
            onChange={(e) => onStatus(e.target.value as StatusFilter)}
          >
            <option value="">All statuses</option>
            <option value="draft">Drafts</option>
            <option value="ready">Ready to export</option>
          </Select>
          <Select
            aria-label="Course"
            className="min-w-0 text-[13px]"
            value={course}
            onChange={(e) => onFilter({ ...filters, course: e.target.value })}
          >
            <option value="">All courses</option>
            {codes.map((code) => (
              <option key={code}>{code}</option>
            ))}
          </Select>
        </div>
      )}
      <div className="flex flex-col rounded-ed-panel border border-ed-line bg-ed-surface lg:min-h-0 lg:flex-1">
        <div ref={area} className="grid lg:min-h-0 lg:flex-1">
          {rows.length ? (
            <ul
              className="divide-y divide-ed-line lg:grid lg:min-h-0 lg:grid-rows-(--draft-rows)"
              style={
                {
                  "--draft-rows": compact
                    ? `repeat(${rows.length}, 3.25rem)`
                    : `repeat(${pageSize}, minmax(0, 1fr))`,
                } as CSSProperties
              }
            >
              {rows.map((doc) => (
                <DraftRow key={doc.id} doc={doc} now={now} />
              ))}
            </ul>
          ) : (
            <div className="place-self-center lg:[&>div]:py-3">
              <EmptyState
                title="No matching drafts"
                action={
                  <Button
                    onClick={() => {
                      onFilter(defaults);
                      onStatus("");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              >
                Try a different title, course or filter.
              </EmptyState>
            </div>
          )}
        </div>
        {pageCount > 1 && (
          <footer className="flex min-h-[calc(2.75rem+1px)] shrink-0 items-center justify-between gap-2 border-t border-ed-line px-3 text-[13px] text-ed-ink-2 sm:min-h-11 lg:px-4">
            <span aria-live="polite">
              {start + 1}–{end} of {filtered.length}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <span aria-live="polite">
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
          </footer>
        )}
      </div>
    </section>
  );
}
