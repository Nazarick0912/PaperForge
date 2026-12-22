import { Link, useNavigate, useSearchParams } from "react-router";
import {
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
  Metadata,
  Menu,
  SegmentedControl,
  Select,
  StatusLabel,
  TextField,
} from "../ui";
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
  return (
    <li className="flex items-center gap-1 pr-1.5 hover:bg-ed-canvas sm:pr-3">
      <Link
        to={editor(doc)}
        className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 xl:py-1 pl-3 sm:pl-4 xl:grid-cols-[auto_minmax(0,1fr)_130px_86px]"
      >
        <Icon size={19} aria-label={types[doc.kind].name} className={color} />
        <div className="col-span-2 min-w-0 xl:col-span-1 xl:leading-[19px]">
          <div className="truncate font-medium" title={title}>
            {title}
          </div>
          <Metadata
            className="text-[13px] text-ed-ink-3"
            items={[
              doc.courseCode,
              ...size(doc),
              doc.dueOn && <time dateTime={doc.dueOn}>{dueDate(doc.dueOn)}</time>,
            ]}
          />
        </div>
        <div className="col-start-2 xl:col-auto">
          <StatusLabel status={doc.status} dirty={!!workingCopies[doc.id]} />
        </div>
        <time
          className="text-right text-[13px] text-ed-ink-3"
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
export const defaults: Filters = { kind: "all", query: "" };
export function Recent({
  docs,
  now,
  filters,
  onFilter,
}: {
  docs: Doc[];
  now: number;
  filters: Filters;
  onFilter: (next: Filters) => void;
}) {
  const [params, setParams] = useSearchParams();
  const raw = params.get("status");
  const status = raw === "draft" || raw === "ready" ? raw : "";
  const { kind, query } = filters;
  const matches = docs.filter(
    (doc) =>
      (!status || doc.status === status) &&
      [docTitle(doc), doc.courseCode].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const filtered = matches.filter((d) => kind === "all" || d.kind === kind);
  return (
    <section id="recent" className="min-w-0 scroll-mt-6">
      <h2 className="text-xl font-semibold tracking-tight">Recent drafts</h2>
      <div className="my-3 flex flex-wrap items-center justify-between gap-3 max-sm:[&_.ed-segments]:w-full max-sm:[&_button]:flex-1 max-sm:[&_button]:gap-1 max-sm:[&_button]:px-1.5">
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
        <Select
          aria-label="Document status"
          value={status}
          className="text-[13px]"
          onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {})}
        >
          <option value="">All statuses</option>
          <option value="draft">Drafts</option>
          <option value="ready">Ready to export</option>
        </Select>
        <div className="relative min-w-40 flex-1">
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
      </div>
      <div className="rounded-ed-panel border border-ed-line bg-ed-surface">
        {filtered.length ? (
          <ul className="divide-y divide-ed-line">
            {filtered.map((doc) => (
              <DraftRow key={doc.id} doc={doc} now={now} />
            ))}
          </ul>
        ) : (
          <EmptyState
            title={docs.length ? "No matching drafts" : "No documents yet"}
            action={
              docs.length ? (
                <Button
                  onClick={() => {
                    onFilter(defaults);
                    setParams({});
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
        )}
      </div>
    </section>
  );
}
