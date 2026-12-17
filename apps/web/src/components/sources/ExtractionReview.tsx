import { summarizeExtraction, type SourceRetrieval } from "@paperforge/shared";
import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { ChevronDown } from "lucide-react";
import { Card } from "../ui/Card";
import { ExtractionStatusBadge } from "./ExtractionStatusBadge";
import { SourceInspection } from "./HybridEvidenceView";
import { SourceSelection } from "./SourceSelection";

const labels = { pdf: "Page", pptx: "Slide", docx: "Paragraph" };
const guidance = {
  visual: [
    "Images or diagrams may be missing.",
    "Add captions or describe key visuals in the source before uploading it again.",
  ],
  table: [
    "Some tables may be incomplete.",
    "Check values against the original and include important rows as selectable text.",
  ],
  text: [
    "Some text could not be read.",
    "Check for missing passages and upload a searchable copy if needed.",
  ],
  order: [
    "The reading order may have changed.",
    "Check the sequence of columns and headings in the preview.",
  ],
  location: [
    "Some source locations are missing.",
    "Check the original document before relying on citations.",
  ],
  other: [
    "Some content may be missing.",
    "Compare the extracted material with the original before sharing your slides.",
  ],
};

function ranges(numbers: number[]) {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < numbers.length; i++) {
    if (numbers[i + 1] === Number(numbers[i]) + 1) continue;
    parts.push(i === start ? String(numbers[i]) : numbers[start] + "–" + numbers[i]);
    start = i + 1;
  }
  return parts;
}

function Locations({
  locations,
  unit,
  expanded,
}: {
  locations: number[];
  unit: string;
  expanded: boolean;
}) {
  if (!locations.length) return null;
  const parts = ranges(locations);
  const short = !expanded && parts.length > 3;
  return (
    <span className="block text-xs text-pf-muted">
      {unit}
      {locations.length > 1 ? "s" : ""}{" "}
      {short ? parts.slice(0, 3).join(", ") + "…" : parts.join(", ")}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="flex flex-col-reverse justify-end gap-1">
      <dt className="text-xs text-pf-muted">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">
        {typeof value === "number" ? value.toLocaleString("en") : value}
      </dd>
    </div>
  );
}

type ReviewProps = ComponentProps<typeof SourceInspection> &
  Pick<SourceRetrieval, "extractionSummary">;

export function ExtractionReview({
  source,
  accountingSummary,
  selection,
  extractionSummary,
}: ReviewProps) {
  const [expanded, setExpanded] = useState(false);
  const { processed, words, affected, groups } = useMemo(
    () => extractionSummary ?? summarizeExtraction(source),
    [source, extractionSummary],
  );
  const unit = labels[source.format];
  const unknown = groups.some((group) => group.unlocated);
  const failed = source.status === "unusable";
  const interactive = Boolean(selection);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (interactive) container.current?.focus();
  }, [interactive, source.id]);
  return (
    <Card
      ref={container}
      tabIndex={-1}
      className="min-w-0 space-y-4 p-4 sm:p-5 focus-visible:outline-pf-primary"
      role="region"
      aria-label="Extraction summary"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 wrap-anywhere font-semibold">{source.fileName}</h3>
        <ExtractionStatusBadge status={source.status} />
      </header>
      <dl className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-3">
        <Metric label={unit + "s processed"} value={processed || "Unknown"} />
        <Metric label="Words extracted" value={words} />
        <Metric
          label={"Affected " + unit.toLowerCase() + "s"}
          value={unknown ? (affected ? "At least " + affected : "Unknown") : affected}
        />
      </dl>
      {failed ? (
        <p role="alert" className="text-sm text-pf-error">
          No usable content was found. Upload a searchable copy with selectable text to generate
          slides.
        </p>
      ) : (
        groups.length > 0 && (
          <div className="space-y-2 text-sm">
            <p className="font-medium">You can generate slides using the available content.</p>
            <ul className="space-y-2">
              {groups.map(({ category, locations }) => (
                <li key={category} className="space-y-1 border-l-2 border-amber-300 pl-3">
                  <p>
                    <span className="font-medium">{guidance[category][0]}</span>{" "}
                    {guidance[category][1]}
                  </p>
                  <Locations locations={locations} unit={unit} expanded={expanded} />
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      {selection && !failed && <SourceSelection source={source} {...selection} />}
      <div className="border-t border-pf-border pt-3">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 text-sm font-medium text-pf-primary-hover"
        >
          Advanced details
          <ChevronDown aria-hidden="true" className={expanded ? "size-4 rotate-180" : "size-4"} />
        </button>
        {expanded && (
          <div className="mt-3 max-h-[32rem] space-y-3 overflow-auto">
            <p className="text-xs leading-5 text-pf-muted">
              Counts use distinct {unit.toLowerCase()}s recorded in the extracted material and
              warnings. The original file may contain more. Words are counted from the saved text.
              {unknown && " Some warnings have no recorded location."}
            </p>
            <SourceInspection source={source} accountingSummary={accountingSummary} />
          </div>
        )}
      </div>
    </Card>
  );
}
