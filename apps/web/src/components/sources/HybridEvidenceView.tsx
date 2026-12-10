import type {
  IngestionAccountingSummary,
  SourceChartAxis,
  SourceChartObservation,
  SourceDocument,
  SourceEquation,
  SourceFigureObservation,
  SourceSegment,
  SourceSegmentEvidence,
  SourceTable,
  SourceTableCell,
  SourceVisualAsset,
} from "@paperforge/shared";
import { useEffect, useState } from "react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Input } from "../ui/Input";
import { isPreviewable, requestVisualPreview } from "../../lib/api/sources";
import { SourceSelection, type SourceSelectionProps } from "./SourceSelection";

export function formatMicroMyr(microMyr: number): string {
  if (microMyr === 0) return "RM 0.0000";
  const myr = microMyr / 1_000_000;
  return "RM " + (microMyr < 100 ? myr.toFixed(6) : myr.toFixed(4));
}

function provenanceLocationText(
  provenance: SourceSegmentEvidence["provenance"] | undefined,
): string | undefined {
  if (!provenance) return undefined;
  switch (provenance.kind) {
    case "pdf":
      return "Page " + provenance.pageNumber;
    case "pptx":
      return "Slide " + provenance.slideNumber;
    case "docx":
      if (provenance.paragraphNumber !== undefined) {
        return "Paragraph " + provenance.paragraphNumber;
      }
      return `Body (${provenance.elementId})`;
  }
}

function locationText(locator: SourceDocument["warnings"][number]["locator"]): string | undefined {
  switch (locator?.kind) {
    case "pdf-page":
      return "Page " + locator.pageNumber;
    case "docx-paragraph":
      return "Paragraph " + locator.paragraphNumber;
    case "pptx-slide":
      return "Slide " + locator.slideNumber;
  }
}

function statusBadgeVariant(status: SourceDocument["status"]): "success" | "warning" | "error" {
  switch (status) {
    case "ready":
      return "success";
    case "partial":
      return "warning";
    case "unusable":
      return "error";
  }
}

function accountingStateLabel(state: IngestionAccountingSummary["state"]): string {
  switch (state) {
    case "no-vision-requests":
      return "No external vision requests";
    case "measured":
      return "Estimated measured";
    case "contains-reserved-or-unknown":
      return "Includes potentially chargeable reservation";
    case "accounting-unavailable":
      return "Accounting unavailable or halted";
  }
}

export function AccountingSummaryCard({ summary }: { summary: IngestionAccountingSummary }) {
  const badgeVariant =
    summary.state === "measured" || summary.state === "no-vision-requests"
      ? "neutral"
      : summary.state === "contains-reserved-or-unknown"
        ? "warning"
        : "error";

  return (
    <section
      aria-label="AI expenditure summary"
      className="space-y-3 rounded-lg border border-pf-border bg-pf-bg/40 p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-pf-text">AI expenditure summary</h3>
        <Badge variant={badgeVariant}>{accountingStateLabel(summary.state)}</Badge>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-pf-border bg-pf-surface p-2.5">
          <dt className="text-xs text-pf-muted">Estimated measured AI expenditure</dt>
          <dd className="mt-1 font-mono text-sm font-semibold text-pf-text">
            {formatMicroMyr(summary.measuredMicroMyr)}
          </dd>
          <p className="text-xs text-pf-muted">{summary.measuredCount} measured attempt(s)</p>
        </div>
        <div className="rounded-md border border-pf-border bg-pf-surface p-2.5">
          <dt className="text-xs text-pf-muted">Potentially chargeable reserved expenditure</dt>
          <dd className="mt-1 font-mono text-sm font-semibold text-pf-text">
            {formatMicroMyr(summary.reservedOrUnknownMicroMyr)}
          </dd>
          <p className="text-xs text-pf-muted">
            {summary.unknownOrReservedCount} reserved/unknown attempt(s)
          </p>
        </div>
        <div className="rounded-md border border-pf-border bg-pf-surface p-2.5">
          <dt className="text-xs text-pf-muted">Total committed amount</dt>
          <dd className="mt-1 font-mono text-sm font-semibold text-pf-text">
            {formatMicroMyr(summary.committedMicroMyr)}
          </dd>
          <p className="text-xs text-pf-muted">{summary.activeAttemptCount} active attempt(s)</p>
        </div>
      </dl>
      {(summary.stoppedByLimit || summary.limitNotice) && (
        <p
          role="note"
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
        >
          {summary.limitNotice ??
            "Visual processing was stopped or skipped because an expenditure limit was reached."}
        </p>
      )}
      <p className="text-xs text-pf-muted">{summary.disclaimer}</p>
    </section>
  );
}

function StructuredTableView({ table }: { table: SourceTable }) {
  const rows = new Map<number, SourceTableCell[]>();
  for (const cell of table.cells) {
    const list = rows.get(cell.row);
    if (list) list.push(cell);
    else rows.set(cell.row, [cell]);
  }
  const orderedRows = [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rowIndex, cells]) => ({
      rowIndex,
      cells: [...cells].sort((a, b) => a.column - b.column),
    }));

  const headerRows = orderedRows.filter((row) => row.cells.every((cell) => cell.role === "header"));
  const bodyRows = orderedRows.filter((row) => !row.cells.every((cell) => cell.role === "header"));

  const renderCellContent = (cell: SourceTableCell) => {
    switch (cell.content.state) {
      case "text":
        return <span className="whitespace-pre-wrap">{cell.content.text}</span>;
      case "empty":
        return (
          <span className="text-xs italic text-pf-muted" aria-label="Empty cell">
            (empty)
          </span>
        );
      case "unreadable":
        return <Badge variant="warning">Unreadable</Badge>;
    }
  };

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full border-collapse border border-pf-border text-left text-sm">
        {table.caption && (
          <caption className="mb-1.5 text-left text-xs font-medium text-pf-muted">
            {table.caption}
          </caption>
        )}
        {headerRows.length > 0 && (
          <thead className="bg-pf-bg/60">
            {headerRows.map(({ rowIndex, cells }) => (
              <tr key={rowIndex}>
                {cells.map((cell) => (
                  <th
                    key={`${cell.row}-${cell.column}`}
                    rowSpan={cell.rowSpan}
                    colSpan={cell.columnSpan}
                    scope="col"
                    className="border border-pf-border px-2.5 py-1.5 font-semibold text-pf-text"
                  >
                    {renderCellContent(cell)}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
        )}
        <tbody>
          {bodyRows.map(({ rowIndex, cells }) => (
            <tr key={rowIndex}>
              {cells.map((cell) =>
                cell.role === "header" ? (
                  <th
                    key={`${cell.row}-${cell.column}`}
                    rowSpan={cell.rowSpan}
                    colSpan={cell.columnSpan}
                    scope="row"
                    className="border border-pf-border bg-pf-bg/40 px-2.5 py-1.5 font-semibold text-pf-text"
                  >
                    {renderCellContent(cell)}
                  </th>
                ) : (
                  <td
                    key={`${cell.row}-${cell.column}`}
                    rowSpan={cell.rowSpan}
                    colSpan={cell.columnSpan}
                    className="border border-pf-border px-2.5 py-1.5 align-top text-pf-text"
                  >
                    {renderCellContent(cell)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EquationView({ equation }: { equation: SourceEquation }) {
  return (
    <div className="space-y-1.5 rounded-md border border-pf-border bg-pf-bg/40 p-3 text-sm">
      {equation.isApproximate && <Badge variant="warning">Approximate expression</Badge>}
      {equation.displayText && (
        <div>
          <span className="text-xs font-medium text-pf-muted">Display text: </span>
          <span className="whitespace-pre-wrap font-mono text-pf-text">{equation.displayText}</span>
        </div>
      )}
      {equation.latex && (
        <div>
          <span className="text-xs font-medium text-pf-muted">
            LaTeX ({equation.latex.derivation}):{" "}
          </span>
          <code className="whitespace-pre-wrap break-all font-mono text-xs text-pf-text">
            {equation.latex.source}
          </code>
        </div>
      )}
      {equation.nativeRepresentation && (
        <div>
          <span className="text-xs font-medium text-pf-muted">
            Native ({equation.nativeRepresentation.format}):{" "}
          </span>
          <code className="whitespace-pre-wrap break-all font-mono text-xs text-pf-text">
            {equation.nativeRepresentation.source}
          </code>
        </div>
      )}
    </div>
  );
}

function FigureView({ figure }: { figure: SourceFigureObservation }) {
  return (
    <div className="space-y-2 rounded-md border border-pf-border bg-pf-bg/40 p-3 text-sm">
      {figure.caption && <p className="font-medium text-pf-text">{figure.caption}</p>}
      {figure.visibleLabels.length > 0 && (
        <div>
          <p className="text-xs font-medium text-pf-muted">Visible labels</p>
          <p className="text-pf-text">{figure.visibleLabels.join(" · ")}</p>
        </div>
      )}
      {figure.components.length > 0 && (
        <div>
          <p className="text-xs font-medium text-pf-muted">Observed components</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {figure.components.map((component) => (
              <li key={component.id}>
                <span className="font-medium">{component.label}</span>
                {component.kind && <span className="text-pf-muted"> ({component.kind})</span>}
                {component.approximateValue && (
                  <span className="text-pf-muted"> — approx. {component.approximateValue}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {figure.relationships.length > 0 && (
        <div>
          <p className="text-xs font-medium text-pf-muted">Observed relationships</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {figure.relationships.map((rel, idx) => (
              <li key={idx}>
                <code>{rel.fromComponentId}</code>{" "}
                {rel.direction === "directed" ? "→" : rel.direction === "undirected" ? "—" : "?"}{" "}
                <code>{rel.toComponentId}</code> ({rel.direction}
                {rel.label ? `: ${rel.label}` : ""}
                {rel.isApproximate ? ", approximate" : ""})
              </li>
            ))}
          </ul>
        </div>
      )}
      {figure.unreadableElements && figure.unreadableElements.length > 0 && (
        <div>
          <p className="text-xs font-medium text-amber-900">Unreadable figure elements</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-amber-950">
            {figure.unreadableElements.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ChartAxisLine({ name, axis }: { name: string; axis: SourceChartAxis }) {
  return (
    <p className="text-xs text-pf-text">
      <span className="font-medium">{name}:</span> {axis.label ?? "Unlabeled"}
      {axis.unit ? ` (${axis.unit})` : ""} ·{" "}
      {axis.scaleAvailable ? "Scale available" : "Scale unavailable"}
      {axis.ticks && axis.ticks.length > 0 ? ` · Ticks: ${axis.ticks.join(", ")}` : ""}
    </p>
  );
}

function ChartView({ chart }: { chart: SourceChartObservation }) {
  return (
    <div className="space-y-2 rounded-md border border-pf-border bg-pf-bg/40 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="neutral">Chart: {chart.chartType}</Badge>
        {chart.title && <span className="font-medium text-pf-text">{chart.title}</span>}
      </div>
      {chart.xAxis && <ChartAxisLine name="X-axis" axis={chart.xAxis} />}
      {chart.yAxis && <ChartAxisLine name="Y-axis" axis={chart.yAxis} />}
      {chart.seriesLabels && chart.seriesLabels.length > 0 && (
        <p className="text-xs text-pf-text">
          <span className="font-medium">Series:</span> {chart.seriesLabels.join(", ")}
        </p>
      )}
      {chart.observedValues.length > 0 && (
        <div>
          <p className="text-xs font-medium text-pf-muted">Observed values</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
            {chart.observedValues.map((point, idx) =>
              point.precision === "exact" ? (
                <li key={idx}>
                  <strong>Exact</strong> · {point.category}
                  {point.series ? ` (${point.series})` : ""}: {point.valueText}
                  {point.unit ? ` ${point.unit}` : ""}
                </li>
              ) : (
                <li key={idx}>
                  <strong>Approximate</strong> · {point.category}
                  {point.series ? ` (${point.series})` : ""}: {point.estimate}{" "}
                  <span className="text-pf-muted">({point.basis})</span>
                </li>
              ),
            )}
          </ul>
        </div>
      )}
      {chart.trends && chart.trends.length > 0 && (
        <div>
          <p className="text-xs font-medium text-pf-muted">Observed trends</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
            {chart.trends.map((trend, idx) => (
              <li key={idx}>{trend}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function EvidenceMetadataBlocks({ evidence }: { evidence: SourceSegmentEvidence }) {
  return (
    <div className="space-y-1.5 text-xs">
      {evidence.uncertainty && (
        <div className="rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-amber-950">
          <p className="font-medium">Uncertainty ({evidence.uncertainty.level})</p>
          <ul className="list-disc pl-4">
            {evidence.uncertainty.notes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      )}
      {evidence.extractionLosses && evidence.extractionLosses.length > 0 && (
        <div className="rounded border border-red-200 bg-red-50/70 px-2.5 py-1.5 text-red-950">
          <p className="font-medium">Material extraction loss</p>
          <ul className="list-disc pl-4">
            {evidence.extractionLosses.map((loss, idx) => (
              <li key={idx}>
                <strong>{loss.reason}:</strong> {loss.explanation}
              </li>
            ))}
          </ul>
        </div>
      )}
      {evidence.limitations && evidence.limitations.length > 0 && (
        <div className="rounded border border-pf-border bg-pf-bg/50 px-2.5 py-1.5 text-pf-muted">
          <p className="font-medium text-pf-text">Extraction limitations</p>
          <ul className="list-disc pl-4">
            {evidence.limitations.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      {evidence.interpretation && (
        <div className="rounded border border-dashed border-pf-border px-2.5 py-1.5 text-pf-muted">
          <p className="font-medium text-pf-text">
            Optional AI interpretation (excluded from generation context)
          </p>
          <p>{evidence.interpretation.summary}</p>
        </div>
      )}
    </div>
  );
}

const assetLabels: Record<SourceVisualAsset["kind"], string> = {
  "embedded-original": "Original embedded image",
  "derived-image": "Derived processing image",
  "rendered-page": "PDF rendered page",
  "rendered-region": "PDF rendered region",
};

function provenanceDetails(provenance: SourceVisualAsset["provenance"]): string {
  if (provenance.kind === "pdf") {
    return provenance.granularity === "region" ? (provenance.regionId ?? "Page region") : "";
  }
  return [
    provenance.section === "speaker-notes" ? "Speaker notes" : undefined,
    provenance.kind === "docx" ? provenance.elementId : undefined,
    provenance.kind === "docx" && provenance.structuralOrder !== undefined
      ? "Structural order " + provenance.structuralOrder
      : undefined,
    provenance.kind === "pptx" ? provenance.shapeName : undefined,
    provenance.kind === "pptx" && provenance.shapeId ? "Shape " + provenance.shapeId : undefined,
    provenance.sourcePart,
    provenance.relationshipId ? "Relationship " + provenance.relationshipId : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

function AssetPreview({ sourceId, asset }: { sourceId: string; asset: SourceVisualAsset }) {
  const [preview, setPreview] = useState<string | "error">();
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void requestVisualPreview(sourceId, asset, controller.signal)
      .then((blob) => {
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setPreview(objectUrl);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreview("error");
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [sourceId, asset]);

  if (preview === "error")
    return (
      <p role="alert" className="text-sm text-pf-muted">
        Visual preview could not be loaded.
      </p>
    );
  if (!preview)
    return (
      <p role="status" className="text-sm text-pf-muted">
        Loading visual preview…
      </p>
    );
  return (
    <img
      src={preview}
      alt={
        "Retained visual asset on " +
        (provenanceLocationText(asset.provenance) ?? "source document")
      }
      onError={() => setPreview("error")}
      className="max-h-64 w-auto rounded border border-pf-border bg-white object-contain"
    />
  );
}

function VisualAssetsGallery({
  sourceId,
  assets,
}: {
  sourceId: string;
  assets: readonly SourceVisualAsset[];
}) {
  const [opened, setOpened] = useState<string>();
  if (assets.length === 0) return null;
  const byId = new Map(assets.map((asset) => [asset.id.toLowerCase(), asset]));
  const groups = new Map<string, SourceVisualAsset[]>();
  for (const asset of assets) {
    const original =
      asset.kind === "derived-image" && asset.provenance.kind !== "pdf"
        ? byId.get(asset.derivedFrom.assetId.toLowerCase())
        : undefined;
    const id = original?.kind === "embedded-original" ? original.id : asset.id;
    const group = groups.get(id) ?? [];
    group.push(asset);
    groups.set(id, group);
  }
  return (
    <section className="space-y-3" aria-label="Retained visual assets">
      <h3 className="font-semibold">Retained visual assets</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {Array.from(groups, ([id, group]) => {
          const provenance = byId.get(id.toLowerCase())!.provenance;
          const active = group.find((asset) => asset.id === opened);
          return (
            <figure
              key={id}
              className="space-y-2 rounded-lg border border-pf-border bg-pf-bg/30 p-3"
            >
              <figcaption className="text-sm">
                <strong>{provenanceLocationText(provenance) ?? "Source document"}</strong>
                <p className="wrap-break-word text-xs text-pf-muted">
                  {provenanceDetails(provenance)}
                </p>
              </figcaption>
              {group.map((asset) => (
                <div key={asset.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <span>
                    {assetLabels[asset.kind]}
                    {asset.widthPx && asset.heightPx
                      ? " · " + asset.widthPx + "×" + asset.heightPx + "px"
                      : ""}
                  </span>
                  {isPreviewable(asset) ? (
                    <Button
                      variant="secondary"
                      aria-pressed={opened === asset.id}
                      onClick={() => setOpened(opened === asset.id ? undefined : asset.id)}
                    >
                      {opened === asset.id ? "Hide " : "Preview "}
                      {assetLabels[asset.kind].toLowerCase()}
                    </Button>
                  ) : (
                    <span className="text-pf-muted">Preview unavailable</span>
                  )}
                </div>
              ))}
              {active && <AssetPreview key={active.id} sourceId={sourceId} asset={active} />}
            </figure>
          );
        })}
      </div>
    </section>
  );
}

export function SourceInspection({
  source,
  accountingSummary,
  selection,
}: {
  source: SourceDocument;
  accountingSummary?: IngestionAccountingSummary;
  selection?: Omit<SourceSelectionProps, "source">;
}) {
  const [copyStatus, setCopyStatus] = useState("");

  const evidenceBySegmentId = new Map<string, SourceSegmentEvidence>(
    source.ingestion?.segmentEvidence.map((ev) => [ev.segmentId.toLowerCase(), ev] as const),
  );

  const groups = new Map<
    string,
    Array<{ readonly segment: SourceSegment; readonly evidence?: SourceSegmentEvidence }>
  >();

  for (const segment of source.segments) {
    const evidence = evidenceBySegmentId.get(segment.id.toLowerCase());
    const label =
      locationText(segment.locator) ??
      provenanceLocationText(evidence?.provenance) ??
      "Location unavailable";
    const list = groups.get(label) ?? [];
    list.push({ segment, evidence });
    groups.set(label, list);
  }

  const visuals = source.ingestion?.unresolvedVisuals ?? [];
  const retainedAssets = source.ingestion?.visualAssets ?? [];
  const hasAiEvidence = source.ingestion?.segmentEvidence.some((ev) => ev.origin === "ai") ?? false;

  return (
    <Card className="space-y-5 p-5">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-pf-text">{source.fileName}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
            <span>Extraction status</span>
            <Badge variant={statusBadgeVariant(source.status)}>
              <strong>{source.status}</strong>
            </Badge>
          </p>
        </div>
      </header>

      <div className="space-y-2">
        <label htmlFor="saved-source-id" className="block text-sm font-medium">
          Persisted source ID
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="saved-source-id"
            value={source.id}
            readOnly
            className="font-mono sm:max-w-sm"
          />
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(source.id);
                setCopyStatus("Source ID copied.");
              } catch {
                setCopyStatus("Select the source ID to copy it.");
              }
            }}
          >
            Copy ID
          </Button>
        </div>
        {copyStatus && <p role="status">{copyStatus}</p>}
      </div>

      {accountingSummary && <AccountingSummaryCard summary={accountingSummary} />}

      {source.status === "unusable" && (
        <p className="text-sm text-pf-muted">
          No usable native text was recovered, and no canonical visual evidence could be finalized
          for this source.
        </p>
      )}

      {source.warnings.length > 0 && (
        <section>
          <h3 className="font-semibold">Extraction warnings</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            {source.warnings.map((warning, index) => {
              const locatorLabel = locationText(warning.locator);
              const displayMessage = locatorLabel
                ? warning.message.replace(
                    new RegExp(
                      `^${locatorLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:·-]\\s*`,
                      "i",
                    ),
                    "",
                  )
                : warning.message;
              return (
                <li key={index}>
                  {locatorLabel && <strong>{locatorLabel} · </strong>}
                  {displayMessage}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section>
        <h3 className="font-semibold">Unresolved visuals ({visuals.length})</h3>
        {visuals.length > 0 && (
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm">
            {visuals.map((visual) => {
              const visualLocation = provenanceLocationText(visual.provenance);
              return (
                <li key={visual.id} className="space-y-1">
                  <div>
                    {visualLocation && <strong>{visualLocation} · </strong>}
                    <span>{visual.explanation}</span>{" "}
                    <span className="text-xs text-pf-muted">({visual.reasonCode})</span>
                  </div>
                  <p className="wrap-break-word text-xs text-pf-muted">
                    {provenanceDetails(visual.provenance)}
                  </p>
                  {visual.limitations && visual.limitations.length > 0 && (
                    <ul className="list-circle pl-5 text-xs text-pf-muted">
                      {visual.limitations.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <VisualAssetsGallery sourceId={source.id} assets={retainedAssets} />
      {selection && <SourceSelection source={source} {...selection} />}

      {groups.size > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold">
            {hasAiEvidence ? "Extracted native and AI-derived evidence" : "Recovered native text"}
          </h3>
          {Array.from(groups, ([label, entries]) => (
            <section
              className="space-y-3 rounded-lg border border-pf-border p-3"
              key={label}
              aria-label={label}
            >
              <h4 className="text-sm font-semibold">{label}</h4>
              <div className="space-y-3">
                {entries.map(({ segment, evidence }) => {
                  const isAi = evidence?.origin === "ai";
                  const kind = evidence?.kind ?? "text";
                  const provenanceBadge = evidence && provenanceDetails(evidence.provenance);

                  return (
                    <article
                      key={segment.id}
                      className="space-y-2 rounded-md border border-pf-border/70 bg-pf-surface p-3"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge variant={isAi ? "warning" : "neutral"}>
                          {isAi ? "AI-derived" : "Native"}
                        </Badge>
                        <Badge variant="neutral">{kind}</Badge>
                        {provenanceBadge && (
                          <span className="font-mono text-pf-muted">{provenanceBadge}</span>
                        )}
                        {isAi && evidence.aiProvenance && (
                          <span className="text-pf-muted">
                            {evidence.aiProvenance.provider} · {evidence.aiProvenance.model}
                          </span>
                        )}
                      </div>

                      {!evidence || (evidence.kind === "text" && evidence.origin === "native") ? (
                        <p className="whitespace-pre-wrap wrap-break-word text-sm">
                          {segment.text}
                        </p>
                      ) : evidence.kind === "text" ? (
                        <p className="whitespace-pre-wrap wrap-break-word text-sm">
                          {evidence.recoveredText}
                        </p>
                      ) : evidence.kind === "table" ? (
                        <StructuredTableView table={evidence.table} />
                      ) : evidence.kind === "equation" ? (
                        <EquationView equation={evidence.equation} />
                      ) : evidence.kind === "figure" ? (
                        <FigureView figure={evidence.figure} />
                      ) : (
                        <ChartView chart={evidence.chart} />
                      )}

                      {evidence && <EvidenceMetadataBlocks evidence={evidence} />}
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </section>
      )}
    </Card>
  );
}
