import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import { Select } from "../../components/studio";
import { SampleCover } from "../../components/studio/SampleCover";
import { studio, suggestTitle } from "../../components/studio/documents";
import { canUseForTeaching, sourceTitle, type Source } from "../../lib/workspace";

const kinds = ["exam", "quiz", "slides"] as const;
type Kind = (typeof kinds)[number];
const names = { exam: "Exam paper", quiz: "Quiz", slides: "Slides" };
const quiet =
  "inline-flex min-h-11 items-center font-medium text-ed-accent underline-offset-4 hover:underline";

function createPath(kind: Kind, source?: Source) {
  return "/" + studio[kind] + "/new" + (source ? "?source=" + encodeURIComponent(source.id) : "");
}

export function Desk({ sources, compact = false }: { sources: Source[]; compact?: boolean }) {
  const [selected, setSelected] = useState("");
  const usable = sources
    .filter(canUseForTeaching)
    .sort(
      (a, b) =>
        (b.createdAt ? Date.parse(b.createdAt) : 0) - (a.createdAt ? Date.parse(a.createdAt) : 0),
    );
  const source = usable.find((s) => s.id === selected) ?? usable[0];
  if (compact && !source) return null;
  const title = source && sourceTitle(source);
  const heading = source ? <>Make something from “{title}”</> : "Start with a document";
  if (compact)
    return (
      <section className="flex flex-wrap items-center justify-between gap-x-4 rounded-ed-panel bg-ed-desk px-4 py-2">
        <h2 className="min-w-0 truncate font-semibold" title={title}>
          {heading}
        </h2>
        <div className="flex flex-wrap gap-x-4">
          {kinds.map((kind) => (
            <Link
              className={quiet}
              key={kind}
              to={createPath(kind, source)}
              state={{ fromStudio: true }}
            >
              Create {kind}
            </Link>
          ))}
        </div>
      </section>
    );
  return (
    <section className="pf-desk grid grid-cols-1 items-center gap-6 rounded-ed-panel bg-ed-desk p-5 sm:p-8">
      <div className="min-w-0">
        <h2
          className="line-clamp-4 text-2xl leading-tight font-semibold tracking-tight wrap-anywhere xl:text-3xl"
          title={title}
        >
          {heading}
        </h2>
        {source ? (
          <>
            {usable.length > 1 && (
              <div className="mt-4">
                <Select
                  label="Source"
                  value={source.id}
                  onChange={(event) => setSelected(event.target.value)}
                >
                  {usable.map((item) => (
                    <option key={item.id} value={item.id}>
                      {sourceTitle(item)}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <Link to="/sources?upload=1" state={{ fromStudio: true }} className={quiet + " mt-2"}>
              Upload another
            </Link>
          </>
        ) : (
          <>
            <p className="mt-3 max-w-sm text-base text-ed-ink-2">
              {sources.length
                ? "None of your sources have selectable text. Upload another document to get started."
                : "Upload a PDF, Word document or PowerPoint to create an exam, quiz or slide deck."}
            </p>
            <Link
              className="ed-button ed-primary mt-5"
              to="/sources?upload=1"
              state={{ fromStudio: true }}
            >
              Upload document <ArrowRight />
            </Link>
            <p className="mt-5 text-ed-ink-2">Or start from scratch</p>
            <div className="flex flex-wrap gap-x-4">
              {kinds.map((kind) => (
                <Link
                  className={quiet}
                  key={kind}
                  to={createPath(kind)}
                  state={{ fromStudio: true }}
                >
                  New {kind}
                </Link>
              ))}
            </div>
          </>
        )}
      </div>
      <div className="pf-samples grid min-w-0 items-end">
        {kinds.map((kind) => {
          const name = source ? suggestTitle(kind, [source], []) : undefined;
          const sample = (
            <>
              <span className="mb-2 block text-center text-xs font-medium text-ed-ink-2">
                Sample
              </span>
              <SampleCover kind={kind} title={name} outline={!!source} />
            </>
          );
          return source ? (
            <Link
              key={kind}
              className="group min-w-0"
              to={createPath(kind, source)}
              state={{ fromStudio: true }}
              aria-label={"Create " + kind}
              title={name}
            >
              {sample}
              <span className="mt-2 flex min-h-11 items-center justify-center gap-1 font-semibold text-ed-accent underline-offset-4 group-hover:underline">
                Create {kind} <ArrowRight size={16} />
              </span>
            </Link>
          ) : (
            <figure key={kind} className="min-w-0">
              {sample}
              <figcaption className="mt-3 text-center font-medium">{names[kind]}</figcaption>
            </figure>
          );
        })}
      </div>
    </section>
  );
}
