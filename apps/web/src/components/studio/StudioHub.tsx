import { SampleCover } from "./SampleCover";
import { useEntryState } from "./entry";
import { useState } from "react";
import { Copy, Ellipsis, FolderOpen, Plus, Search, Trash2 } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  deleteDoc,
  duplicateDoc,
  pendingCount,
  IncompleteCopyError,
  useLibrary,
  useWorkspace,
  errorMessage,
} from "../../lib/workspace";
import {
  Button,
  EmptyState,
  IconButton,
  PageHeader,
  SegmentedControl,
  StatusLabel,
  TextField,
} from "./Controls";
import { Menu, ConfirmDialog } from "./Overlays";
import { Metadata } from "./Metadata";
import type { DocSummary as Doc } from "../../lib/workspace";
import type { ReactNode } from "react";
import { toast, toastWarning } from "../../lib/workspace/notifications";
import { deletionWarning, moduleIcons, size, elapsed, studio, docTitle, editor } from "./documents";

export function useDuplicate() {
  const navigate = useNavigate();
  return async function duplicate(id: string, savedOnly = false) {
    try {
      const copy = await duplicateDoc(id, savedOnly);
      if (copy)
        toast(
          "Copy created",
          () => navigate(editor(copy), { state: { fromStudio: true } }),
          "Open",
        );
    } catch (e) {
      if (e instanceof IncompleteCopyError)
        toastWarning(e.message, () => void duplicate(id, true), "Copy saved version");
      else toastWarning(errorMessage(e));
    }
  };
}

const labels = { exam: "exam", quiz: "quiz", slides: "slide deck" };
const options = [
  { value: "all", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "ready", label: "Ready to export" },
];

export function StudioHub<K extends Doc["kind"]>({
  kind,
  cover,
}: {
  kind: K;
  cover: (doc: Doc & { kind: K }, className: string) => ReactNode;
}) {
  const [now] = useState(() => Date.now());
  const duplicate = useDuplicate();
  const plural = studio[kind];
  const hub = "/" + plural;
  const label = labels[kind];
  const state = useWorkspace();
  const library = useLibrary(kind);
  const [remove, setRemove] = useState<Doc>();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [query, setQuery] = useEntryState("query", "");
  const status = options.find((o) => o.value === params.get("status"))?.value ?? "all";
  const docs = library.docs.filter((d): d is Doc & { kind: K } => d.kind === kind);
  const results = docs
    .filter(
      (d) =>
        (status === "all" || d.status === status) &&
        [d.title, d.courseCode, library.courses.find((c) => c.code === d.courseCode)?.title]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const Icon: typeof Plus = moduleIcons[kind];
  const empty = library.status === "ready" && !docs.length;
  const create = (
    <Button
      variant="primary"
      onClick={() => navigate(hub + "/new", { state: { fromStudio: true } })}
    >
      <Plus />
      New {label}
    </Button>
  );
  return (
    <div className="mx-auto max-w-[1224px] p-4 sm:p-8">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Icon aria-hidden />
            {plural[0]!.toUpperCase() + plural.slice(1)}
          </span>
        }
      >
        {!empty && create}
      </PageHeader>
      {!empty && (
        <div className="my-6 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search
              size={16}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ed-ink-3"
            />
            <TextField
              type="search"
              className="pl-9"
              aria-label={"Search " + plural}
              placeholder="Search by title or course"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <SegmentedControl
            label="Status"
            options={options}
            value={status}
            onChange={(value) => setParams(value === "all" ? {} : { status: value })}
          />
        </div>
      )}
      <div className="mt-6 divide-y divide-ed-line rounded-ed-panel border border-ed-line bg-ed-surface">
        {results.map((doc) => {
          const url = hub + "/" + doc.id;
          return (
            <div
              key={doc.id}
              className="relative flex min-h-32 items-center gap-2 px-2 py-3 first:rounded-t-ed-panel last:rounded-b-ed-panel hover:bg-ed-canvas sm:gap-4 sm:px-4"
            >
              <div className="grid w-16 shrink-0 place-items-center sm:w-24 xl:w-36">
                {cover(doc, kind === "slides" ? "w-full" : "w-14 sm:w-[68px]")}
              </div>
              <div className="grid min-w-0 flex-1 items-center gap-1 md:grid-cols-[minmax(0,1fr)_128px_136px] md:gap-3 xl:grid-cols-[minmax(0,1fr)_168px_172px]">
                <div className="min-w-0">
                  <Link
                    className="line-clamp-2 text-base leading-snug font-semibold wrap-anywhere after:absolute after:inset-0"
                    to={url}
                    state={{ fromStudio: true }}
                  >
                    {docTitle(doc)}
                  </Link>
                  <Metadata
                    className="mt-1 text-[13px] text-ed-ink-2"
                    items={[doc.courseCode, ...size(doc)]}
                  />
                </div>
                <StatusLabel
                  status={doc.status}
                  dirty={!!state.workingCopies[doc.id]}
                  pending={pendingCount(state, doc.id)}
                />
                <div className="flex flex-wrap gap-x-2 text-xs text-ed-ink-3 sm:text-[13px] md:flex-col">
                  {doc.updatedAt && (
                    <time dateTime={doc.updatedAt}>
                      Edited {elapsed(doc.updatedAt, now).toLowerCase()}
                    </time>
                  )}
                </div>
              </div>
              <Menu
                align="end"
                label="Document actions"
                trigger={
                  <IconButton className="relative" label={"Actions for " + doc.title}>
                    <Ellipsis />
                  </IconButton>
                }
                items={[
                  {
                    label: "Open",
                    icon: <FolderOpen />,
                    onSelect: () => navigate(url, { state: { fromStudio: true } }),
                  },
                  {
                    label: "Duplicate",
                    icon: <Copy />,
                    onSelect: () => {
                      duplicate(doc.id);
                    },
                  },
                  {
                    label: "Delete",
                    icon: <Trash2 />,
                    danger: true,
                    onSelect: () => setRemove(doc),
                  },
                ]}
              />
            </div>
          );
        })}
        {library.status === "loading" && (
          <p role="status" className="p-4">
            Loading…
          </p>
        )}
        {library.status === "error" && (
          <p role="alert" className="p-4">
            {library.error} <Button onClick={library.reload}>Retry</Button>
          </p>
        )}
        {remove && (
          <ConfirmDialog
            open
            title={"Delete " + docTitle(remove) + "?"}
            onClose={() => setRemove(undefined)}
            onConfirm={() => {
              void deleteDoc(remove.id).catch((e) => toastWarning(errorMessage(e)));
            }}
          >
            {deletionWarning(remove)}
          </ConfirmDialog>
        )}
        {library.status === "ready" &&
          !results.length &&
          (docs.length ? (
            <EmptyState
              title={"No matching " + plural}
              action={
                <Button
                  onClick={() => {
                    setQuery("");
                    setParams({});
                  }}
                >
                  Clear filters
                </Button>
              }
            />
          ) : (
            <EmptyState title={"No " + plural + " yet"} action={create}>
              <div
                aria-hidden="true"
                className={
                  "mx-auto my-2 -rotate-3 text-left " + (kind === "slides" ? "w-44" : "w-24")
                }
              >
                <SampleCover kind={kind} />
              </div>
            </EmptyState>
          ))}
      </div>
    </div>
  );
}
