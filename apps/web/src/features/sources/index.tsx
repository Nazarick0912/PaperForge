import { Search, Upload } from "lucide-react";
import { useSearchParams } from "react-router";
import {
  Button,
  EmptyState,
  FormatBadge,
  PageHeader,
  Select,
  TextField,
} from "../../components/studio";
import { sourceTitle, useLibrary, type Source } from "../../lib/workspace";
import { count } from "../../components/studio/documents";
import { SourceDetails } from "./SourceDetails";
import { UploadDialog } from "../../components/studio/Upload";
import { sourceStatus } from "../../components/studio/sourceStatus";

const columns = "grid-cols-[minmax(0,1fr)_140px_100px_135px_90px] gap-x-4";

function SourceRow({
  source,
  open,
  selected,
}: {
  source: Source;
  open: () => void;
  selected: boolean;
}) {
  const title = sourceTitle(source);
  const date = source.createdAt && new Date(source.createdAt);
  const status = sourceStatus(source);
  return (
    <li className={selected ? "bg-ed-accent-soft" : "hover:bg-ed-canvas"}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={selected}
        onClick={open}
        className={
          "w-full min-w-0 px-3 py-4 text-left sm:px-5 min-[1200px]:grid min-[1200px]:items-center " +
          columns
        }
      >
        <span className="flex min-w-0 items-start gap-3">
          <FormatBadge format={source.format} />
          <span className="min-w-0">
            <span className="block font-medium wrap-anywhere">{title}</span>
            {source.fileName !== title && (
              <span className="block truncate text-[13px] text-ed-ink-3" title={source.fileName}>
                {source.fileName}
              </span>
            )}
          </span>
        </span>
        <span className="mt-2 flex flex-wrap gap-x-2 pl-[60px] text-[13px] text-ed-ink-2 min-[1200px]:contents">
          <span>{source.courseCode || "No course"}</span>
          <span>{count(source.segmentCount, "excerpt")}</span>
          <span
            className={
              "inline-flex items-center gap-1.5 " + (status === "Ready" ? "" : "text-ed-warn")
            }
          >
            <span
              className={
                "size-1.5 rounded-full " + (status === "Ready" ? "bg-ed-ok" : "bg-ed-warn")
              }
            />
            {status}
          </span>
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
        </span>
      </button>
    </li>
  );
}

export function SourcesPage() {
  const library = useLibrary("sources");
  const { sources, courses, status } = library;
  const [params, setParams] = useSearchParams();
  const query = params.get("search") ?? "";
  const course = params.get("course") ?? "";
  const unassigned = params.get("unassigned") === "1";
  const format = params.get("format") ?? "";
  const sort = params.get("sort") ?? "newest";
  const upload = params.get("upload") === "1";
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
        <Button variant="primary" onClick={() => patch({ upload: "1" }, false)}>
          <Upload /> Upload document
        </Button>
      </PageHeader>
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
      {(sources.length > 0 || status === "ready") && (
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
            {sources.some((source) => !source.courseCode) && (
              <option value="unassigned">Unassigned</option>
            )}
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
      {upload && <UploadDialog courses={courses} close={close} openSource={openSource} />}
    </div>
  );
}
