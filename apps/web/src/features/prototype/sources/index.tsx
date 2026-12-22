import { Search, Upload } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import { courseCodes, useWorkspace } from "../store";
import type { Source } from "../types";
import { Button, Chip, EmptyState, FormatBadge, PageHeader, Select, TextField } from "../ui";
import { defaults, filterSources, formats, units } from "./library";
import { Details } from "./Details";
import { SourceMenu } from "./SourceMenu";
import { UploadDialog } from "./Upload";

const columns = "grid-cols-[minmax(0,1fr)_140px_100px_135px_90px] gap-x-4";
function SourceRow({
  source,
  selected,
  open,
}: {
  source: Source;
  selected: boolean;
  open: () => void;
}) {
  const processing = source.status === "processing";
  const date = new Date(source.addedAt);
  return (
    <li
      className={
        "flex items-center pr-1 sm:pr-3 " + (selected ? "bg-ed-accent-soft" : "hover:bg-ed-canvas")
      }
    >
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={selected}
        onClick={open}
        className={
          "min-w-0 flex-1 py-4 pl-3 text-left sm:pl-5 min-[1200px]:grid min-[1200px]:items-center " +
          columns
        }
      >
        <span className="flex min-w-0 items-start gap-3">
          <FormatBadge format={source.format} />
          <span className="min-w-0">
            <span className="block font-medium wrap-anywhere">{source.title}</span>
            <span className="block truncate text-[13px] text-ed-ink-3" title={source.filename}>
              {source.filename}
            </span>
            {!processing && (
              <span className="mt-2 flex flex-wrap gap-1.5">
                {source.topics.slice(0, 3).map((topic, i) => (
                  <span
                    className={
                      "inline-flex min-w-0 items-center gap-1.5 " +
                      (i === 2 ? "max-sm:hidden min-[1200px]:max-[1359px]:hidden" : "")
                    }
                    key={topic}
                  >
                    <Chip className="text-xs wrap-anywhere">{topic}</Chip>
                    {i > 0 && source.topics.length > i + 1 && (
                      <span
                        className={
                          "text-xs text-ed-ink-3 " +
                          (i === 1 ? "hidden max-sm:inline min-[1200px]:max-[1359px]:inline" : "")
                        }
                        title={source.topics.join(", ")}
                      >
                        +{source.topics.length - i - 1}
                      </span>
                    )}
                  </span>
                ))}
              </span>
            )}
          </span>
        </span>
        <span className="mt-2 flex flex-wrap gap-x-2 pl-[60px] text-[13px] text-ed-ink-2 min-[1200px]:contents">
          <span className="min-[1200px]:grid">
            <span className="pr-2 text-ed-ink">
              {source.courseCode || (
                <span className="text-ed-accent underline underline-offset-2">Add course</span>
              )}
            </span>
            <span className="text-ed-ink-3">{source.kind}</span>
          </span>
          <span>{units(source)}</span>
          <span
            className={
              "inline-flex items-center gap-1.5 " +
              (source.status === "check" ? "text-ed-warn" : "")
            }
          >
            <span
              className={
                "size-1.5 rounded-full " +
                { ready: "bg-ed-ok", check: "bg-ed-warn", processing: "bg-ed-slides" }[
                  source.status
                ]
              }
            />
            {processing ? source.statusNote : source.status === "check" ? "Needs check" : "Ready"}
          </span>
          <time className="text-ed-ink-3" dateTime={source.addedAt} title={date.toLocaleString()}>
            <span className="min-[1200px]:hidden">Added </span>
            {date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
          </time>
        </span>
      </button>
      <SourceMenu source={source} />
    </li>
  );
}

export function SourcesPage() {
  const workspace = useWorkspace();
  const { sources } = workspace;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filters = {
    query: params.get("search") ?? "",
    course: params.get("course") ?? "",
    format: params.get("format") ?? "",
    sort: params.get("sort") ?? defaults.sort,
  };
  const upload = params.get("upload") === "1";
  const open = upload ? null : params.get("open");
  const current = sources.find((s) => s.id === open);
  const filtered = filterSources(sources, filters);
  const index = filtered.findIndex((s) => s.id === open);
  const codes = courseCodes(workspace);
  if (sources.some((source) => !source.courseCode)) codes.push("Unassigned");
  function close() {
    const next = new URLSearchParams(params);
    for (const key of ["open", "page", "upload", "review"]) next.delete(key);
    setParams(next, { replace: true });
  }
  function change(id: string, replace = true) {
    const next = new URLSearchParams(params);
    next.set("open", id);
    next.delete("page");
    next.delete("review");
    const query = filters.query.trim().toLowerCase();
    const match =
      query &&
      sources
        .find((s) => s.id === id)
        ?.sections.find((s) =>
          [s.heading, s.excerpt].some((text) => text.toLowerCase().includes(query)),
        );
    if (match) next.set("page", String(match.page));
    setParams(next, { replace });
  }
  function patch(key: keyof typeof filters, value: string) {
    const next = new URLSearchParams(params);
    const param = key === "query" ? "search" : key;
    if (value === defaults[key]) next.delete(param);
    else next.set(param, value);
    setParams(next, { replace: true });
  }
  return (
    <div className="mx-auto max-w-[1224px] p-4 sm:p-8">
      <PageHeader title="Source Library">
        <Button
          variant="primary"
          onClick={() => setParams({ ...Object.fromEntries(params), upload: "1" })}
        >
          <Upload />
          Upload document
        </Button>
      </PageHeader>
      {!!sources.length && (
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
              placeholder="Search titles, files, topics or text"
              value={filters.query}
              onChange={(e) => patch("query", e.target.value)}
            />
          </div>
          <Select
            aria-label="Format"
            value={filters.format}
            onChange={(e) => patch("format", e.target.value)}
          >
            <option value="">All formats</option>
            {formats.map((format) => (
              <option key={format} value={format}>
                {format.toUpperCase()}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Course"
            value={filters.course}
            onChange={(e) => patch("course", e.target.value)}
          >
            <option value="">All courses</option>
            {[...new Set([...codes, filters.course].filter(Boolean))].map((code) => (
              <option key={code}>{code}</option>
            ))}
          </Select>
          <div className="max-sm:col-span-full">
            <Select
              aria-label="Sort sources"
              value={filters.sort}
              onChange={(e) => patch("sort", e.target.value)}
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="title">Title (A to Z)</option>
            </Select>
          </div>
        </div>
      )}
      {open && !current && (
        <div className="my-3 flex items-center justify-between gap-3 text-ed-ink-2" role="status">
          This source is no longer in the library.
          <Button compact onClick={close}>
            Dismiss
          </Button>
        </div>
      )}
      {filtered.length ? (
        <div className="rounded-ed-panel border border-ed-line bg-ed-surface">
          <div
            aria-hidden="true"
            className={
              "hidden border-b border-ed-line py-3 pr-12 pl-5 text-[13px] font-medium text-ed-ink-2 min-[1200px]:grid " +
              columns
            }
          >
            <span>Documents ({filtered.length})</span>
            <span>Course and type</span>
            <span>Length</span>
            <span>Status</span>
            <span>Added</span>
          </div>
          <ul className="divide-y divide-ed-line">
            {filtered.map((source) => (
              <SourceRow
                key={source.id}
                source={source}
                selected={source.id === open}
                open={() => change(source.id, false)}
              />
            ))}
          </ul>
        </div>
      ) : sources.length ? (
        <EmptyState
          title="No matching sources"
          action={<Button onClick={() => setParams({}, { replace: true })}>Clear filters</Button>}
        >
          Try another topic or remove a filter.
        </EmptyState>
      ) : (
        <EmptyState title="Your library is empty">
          Upload a PDF, DOCX or PPTX to start creating exams, quizzes and slides.
        </EmptyState>
      )}
      {current && (
        <Details
          key={current.id}
          review={params.has("review")}
          source={current}
          page={Number(params.get("page"))}
          previous={filtered[index - 1]}
          next={index < 0 ? undefined : filtered[index + 1]}
          change={change}
          close={close}
        />
      )}
      {upload && (
        <UploadDialog
          close={close}
          openSource={(id, replace = true) => {
            const next = new URLSearchParams(params);
            for (const key of ["upload", "page", "review"]) next.delete(key);
            next.set("open", id);
            void navigate({ pathname: "/prototype/sources", search: next.toString() }, { replace });
          }}
        />
      )}
    </div>
  );
}
