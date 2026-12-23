import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import { DocThumb, Select } from "../../components/studio";
import { PreviewLines } from "../../components/studio/GenerationPreview";
import { SlidePreview } from "../../components/studio/SlidePreview";
import { studio, suggestTitle } from "../../components/studio/documents";
import { canUseForTeaching, sourceTitle, type Source } from "../../lib/workspace";

const kinds = ["exam", "quiz", "slides"] as const;
type Kind = (typeof kinds)[number];
const names = { exam: "Exam paper", quiz: "Quiz", slides: "Slides" };
const samples = {
  exam: "The water cycle test",
  quiz: "The water cycle quiz",
  slides: "The water cycle",
};
const quiet =
  "inline-flex min-h-11 items-center font-medium text-ed-accent underline-offset-4 hover:underline";

function Sample({ kind, title, outline }: { kind: Kind; title: string; outline: boolean }) {
  if (kind === "slides")
    return (
      <DocThumb width={960} height={540}>
        <SlidePreview
          thumbnail
          theme="deep-navy"
          slide={{ id: "sample", layout: "title", title, sourceReferences: [] }}
        />
      </DocThumb>
    );
  if (kind === "quiz")
    return (
      <DocThumb width={320} height={452}>
        <div className="p-7 text-base">
          <p className="border-b-4 border-ed-quiz pb-2 text-sm font-semibold tracking-widest text-ed-quiz uppercase">
            Quick quiz
          </p>
          <p className="mt-4 line-clamp-2 text-2xl font-bold leading-tight wrap-anywhere">
            {title}
          </p>
          <div className="mt-5 font-medium">
            {outline ? (
              <PreviewLines />
            ) : (
              "1. Which process turns water vapour into liquid droplets?"
            )}
          </div>
          <ol className="mt-3 grid gap-1">
            {["Evaporation", "Condensation", "Precipitation", "Infiltration"].map((choice, i) => (
              <li
                key={choice}
                className={
                  "flex items-center gap-3 rounded-ed-control border px-3 py-2 " +
                  (!outline && i === 1
                    ? "border-ed-quiz bg-ed-quiz-soft font-semibold text-ed-quiz"
                    : "border-ed-line")
                }
              >
                <span>{String.fromCharCode(65 + i)}</span>
                {outline ? <span className="h-1 w-2/3 rounded-full bg-ed-line" /> : choice}
                {!outline && i === 1 && <span className="ml-auto">✓</span>}
              </li>
            ))}
          </ol>
        </div>
      </DocThumb>
    );
  return (
    <DocThumb width={320} height={452}>
      <div className="p-7 font-ed-paper text-base leading-tight">
        <div className="flex justify-between border-y py-2 text-sm">
          <span>15 minutes</span>
          <span>10 marks</span>
        </div>
        <p className="my-5 line-clamp-2 text-center text-2xl font-bold leading-tight wrap-anywhere">
          {title}
        </p>
        <p className="font-bold">Section A · Short answers</p>
        {outline ? (
          <div className="mt-5 space-y-5">
            <PreviewLines />
            <PreviewLines />
          </div>
        ) : (
          <>
            <p className="mt-3">
              1. Define evaporation. <span className="float-right">[2]</span>
            </p>
            <p className="mt-3">
              2. Name two forms of precipitation. <span className="float-right">[2]</span>
            </p>
          </>
        )}
        <p className="mt-6 border-t pt-4 font-bold">Section B · Explanation</p>
        {outline ? (
          <PreviewLines />
        ) : (
          <p className="mt-3">
            3. Explain how water from a lake can return as rain.{" "}
            <span className="float-right">[6]</span>
          </p>
        )}
        <div className="mt-7 h-7 border-y border-ed-line" />
      </div>
    </DocThumb>
  );
}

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
          const name = source ? suggestTitle(kind, source, []) : samples[kind];
          const sample = (
            <>
              <span className="mb-2 block text-center text-xs font-medium text-ed-ink-2">
                Sample
              </span>
              <Sample kind={kind} title={name} outline={!!source} />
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
