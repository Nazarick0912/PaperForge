import {
  sourceReferenceResolves,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";

import { useState } from "react";

export type SourcePurpose = "structural" | "instructional";

export interface SourceSelectionProps {
  readonly source: SourceDocument;
  readonly purpose: SourcePurpose;
  readonly references: readonly SourceReference[];
  readonly onChange: (references: readonly SourceReference[]) => void;
  /** Module policy for the current purpose, applied after canonical eligibility checks. */
  readonly allowsReference?: (
    reference: SourceReference,
    source: SourceDocument,
    purpose: SourcePurpose,
  ) => boolean;
}

export function SourceSelection({
  source,
  purpose,
  references,
  onChange,
  allowsReference,
}: SourceSelectionProps) {
  const [choosing, setChoosing] = useState(false);
  const belongsToSource = (reference: SourceReference) =>
    reference.documentId.toLowerCase() === source.id.toLowerCase();
  const wholeReference = { documentId: source.id };
  const selected = references.filter(belongsToSource);
  const wholeSelected = selected.some((reference) => reference.segmentId === undefined);
  const isAllowed = (reference: SourceReference) =>
    source.status !== "unusable" && (allowsReference?.(reference, source, purpose) ?? true);
  const selectedIds = new Set(selected.map(({ segmentId }) => segmentId?.toLowerCase()));
  const segments = source.segments.map((segment) => {
    const reference = { documentId: source.id, segmentId: segment.id };
    return { segment, reference, allowed: isAllowed(reference) };
  });
  const eligible = segments.filter(({ allowed }) => allowed);
  const wholeAllowed =
    segments.length > 0 && eligible.length === segments.length && isAllowed(wholeReference);
  const setWhole = (checked: boolean) =>
    onChange([
      ...references.filter((reference) =>
        checked
          ? !belongsToSource(reference)
          : !(belongsToSource(reference) && reference.segmentId === undefined),
      ),
      ...(checked ? [wholeReference] : []),
    ]);

  return (
    <fieldset className="space-y-2 rounded-lg border border-pf-border p-3">
      <legend className="px-1 font-semibold">
        {purpose === "structural" ? "Structural" : "Instructional"} material
      </legend>
      {source.status === "partial" && (
        <p className="text-sm text-pf-muted">
          Extraction is partial. Review the warnings before using this evidence.
        </p>
      )}
      {eligible.length === 0 && !wholeSelected && (
        <p className="text-sm text-pf-muted">No eligible evidence for this selection.</p>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={wholeSelected}
          disabled={!wholeAllowed && !wholeSelected}
          onChange={(event) => setWhole(event.target.checked)}
        />
        Select the whole source
      </label>
      {segments.length > 0 && (
        <div className="text-sm">
          <button
            type="button"
            className="cursor-pointer font-medium text-pf-primary-hover"
            aria-expanded={choosing}
            onClick={() => setChoosing(!choosing)}
          >
            Choose individual excerpts
          </button>
          {choosing && wholeSelected && (
            <p className="text-pf-muted">
              Clear the whole source selection to choose individual passages.
            </p>
          )}
          {choosing && (
            <ul className="mt-2 max-h-56 space-y-2 overflow-auto">
              {segments.map(({ segment, reference, allowed }, index) => {
                const matches = (candidate: SourceReference) =>
                  belongsToSource(candidate) &&
                  candidate.segmentId?.toLowerCase() === segment.id.toLowerCase();
                const checked = selectedIds.has(segment.id.toLowerCase());
                return (
                  <li key={segment.id}>
                    <label className="flex items-start gap-2">
                      <input
                        className="mt-1"
                        type="checkbox"
                        checked={checked}
                        disabled={wholeSelected || (!checked && !allowed)}
                        onChange={(event) => {
                          if (!event.target.checked)
                            onChange(references.filter((item) => !matches(item)));
                          else if (allowed && sourceReferenceResolves(reference, source))
                            onChange([...references, reference]);
                        }}
                      />
                      <span>
                        Excerpt {index + 1} ·{" "}
                        {segment.text.length > 120
                          ? segment.text.slice(0, 120) + "…"
                          : segment.text}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </fieldset>
  );
}
