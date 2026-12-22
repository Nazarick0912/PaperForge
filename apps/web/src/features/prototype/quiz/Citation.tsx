import { Link } from "react-router";
import { BookOpen, ArrowUpRight } from "lucide-react";
import { useWorkspace } from "../store";
import type { Citation } from "../types";
import { Popover, RichTextView } from "../ui";
export function CitationPill({ citation }: { citation?: Citation }) {
  const source = useWorkspace().sources.find((s) => s.id === citation?.sourceId);
  if (!citation) return null;
  if (!source) return <span className="text-xs text-ed-ink-3">Source removed</span>;
  const slide = source.format === "pptx";
  return (
    <Popover
      label="Source citation"
      className="w-80"
      trigger={
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-ed-canvas px-2.5 text-xs font-medium text-ed-ink-2 hover:bg-ed-sunken sm:min-h-6"
        >
          <BookOpen size={13} />
          {slide ? "Slide " : "p. "}
          {citation.page}
        </button>
      }
    >
      <h3 className="font-semibold wrap-anywhere">{source.title}</h3>
      <p className="mt-1 text-[13px] text-ed-ink-3">
        {slide ? "Slide " : "Page "}
        {citation.page}
      </p>
      <blockquote className="my-3 font-ed-paper text-base">
        “<RichTextView value={citation.snippet} />”
      </blockquote>
      <Link
        className="inline-flex items-center gap-1 font-medium text-ed-accent hover:underline"
        to={"/prototype/sources?open=" + encodeURIComponent(source.id) + "&page=" + citation.page}
      >
        Open source <ArrowUpRight size={16} />
      </Link>
    </Popover>
  );
}
