import type {
  SourceChartAxis,
  SourceChartObservation,
  SourceFigureObservation,
  SourceSegmentEvidence,
  SourceTable,
  SourceTableCell,
  SourceVisualAsset,
} from "@paperforge/shared";
import { useEffect, useState } from "react";
import { Button, Chip } from "../studio/Controls";
import { RichTextView, serialiseRichText } from "../studio/RichText";
import { requestVisualPreview } from "../../lib/api/sources";
import { errorMessage } from "../../lib/workspace";

export function ImageReadingLabel() {
  return (
    <div>
      <Chip>Read from image</Chip>
    </div>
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
          <span className="text-xs italic text-ed-ink-3" aria-label="Empty cell">
            (empty)
          </span>
        );
      case "unreadable":
        return <Chip className="bg-ed-warn-soft text-ed-warn">Unreadable</Chip>;
    }
  };

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full border-collapse border border-ed-line text-left text-sm">
        {table.caption && (
          <caption className="mb-1.5 text-left text-xs font-medium text-ed-ink-3">
            {table.caption}
          </caption>
        )}
        {headerRows.length > 0 && (
          <thead className="bg-ed-canvas/60">
            {headerRows.map(({ rowIndex, cells }) => (
              <tr key={rowIndex}>
                {cells.map((cell) => (
                  <th
                    key={`${cell.row}-${cell.column}`}
                    rowSpan={cell.rowSpan}
                    colSpan={cell.columnSpan}
                    scope="col"
                    className="border border-ed-line px-2.5 py-1.5 font-semibold text-ed-ink"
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
                    className="border border-ed-line bg-ed-canvas/40 px-2.5 py-1.5 font-semibold text-ed-ink"
                  >
                    {renderCellContent(cell)}
                  </th>
                ) : (
                  <td
                    key={`${cell.row}-${cell.column}`}
                    rowSpan={cell.rowSpan}
                    colSpan={cell.columnSpan}
                    className="border border-ed-line px-2.5 py-1.5 align-top text-ed-ink"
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

function FigureView({ figure }: { figure: SourceFigureObservation }) {
  const labels = new Map(
    figure.components.map((component) => [component.id.toLowerCase(), component.label]),
  );
  return (
    <div className="space-y-2 rounded-md border border-ed-line bg-ed-canvas/40 p-3 text-sm">
      {figure.caption && <p className="font-medium text-ed-ink">{figure.caption}</p>}
      {figure.visibleLabels.length > 0 && (
        <div>
          <p className="text-xs font-medium text-ed-ink-3">Visible labels</p>
          <p className="text-ed-ink">{figure.visibleLabels.join(" · ")}</p>
        </div>
      )}
      {figure.components.length > 0 && (
        <div>
          <p className="text-xs font-medium text-ed-ink-3">Observed components</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {figure.components.map((component) => (
              <li key={component.id}>
                <span className="font-medium">{component.label}</span>
                {component.kind && <span className="text-ed-ink-3"> ({component.kind})</span>}
                {component.approximateValue && (
                  <span className="text-ed-ink-3"> — approx. {component.approximateValue}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {figure.relationships.length > 0 && (
        <div>
          <p className="text-xs font-medium text-ed-ink-3">Observed relationships</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {figure.relationships.map((rel, idx) => (
              <li key={idx}>
                <span>
                  {labels.get(rel.fromComponentId.toLowerCase()) ?? "Unlabeled component"}
                </span>{" "}
                {rel.direction === "directed" ? "→" : rel.direction === "undirected" ? "—" : "?"}{" "}
                <span>{labels.get(rel.toComponentId.toLowerCase()) ?? "Unlabeled component"}</span>{" "}
                ({rel.direction}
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
    <p className="text-xs text-ed-ink">
      <span className="font-medium">{name}:</span> {axis.label ?? "Unlabeled"}
      {axis.unit ? ` (${axis.unit})` : ""} ·{" "}
      {axis.scaleAvailable ? "Scale available" : "Scale unavailable"}
      {axis.ticks && axis.ticks.length > 0 ? ` · Ticks: ${axis.ticks.join(", ")}` : ""}
    </p>
  );
}

function ChartView({ chart }: { chart: SourceChartObservation }) {
  return (
    <div className="space-y-2 rounded-md border border-ed-line bg-ed-canvas/40 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Chip>{chart.chartType} chart</Chip>
        {chart.title && <span className="font-medium text-ed-ink">{chart.title}</span>}
      </div>
      {chart.xAxis && <ChartAxisLine name="X-axis" axis={chart.xAxis} />}
      {chart.yAxis && <ChartAxisLine name="Y-axis" axis={chart.yAxis} />}
      {chart.seriesLabels && chart.seriesLabels.length > 0 && (
        <p className="text-xs text-ed-ink">
          <span className="font-medium">Series:</span> {chart.seriesLabels.join(", ")}
        </p>
      )}
      {chart.observedValues.length > 0 && (
        <div>
          <p className="text-xs font-medium text-ed-ink-3">Observed values</p>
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
                  <span className="text-ed-ink-3">({point.basis})</span>
                </li>
              ),
            )}
          </ul>
        </div>
      )}
      {chart.trends && chart.trends.length > 0 && (
        <div>
          <p className="text-xs font-medium text-ed-ink-3">Observed trends</p>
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

export type StructuredEntry = Exclude<SourceSegmentEvidence, { kind: "text" }>;

export function StructuredContent({ entry }: { entry: StructuredEntry }) {
  switch (entry.kind) {
    case "table":
      return <StructuredTableView table={entry.table} />;
    case "figure":
      return <FigureView figure={entry.figure} />;
    case "chart":
      return <ChartView chart={entry.chart} />;
    case "equation":
      return (
        <div className="grid gap-2 overflow-auto text-sm">
          {entry.equation.isApproximate && (
            <span className="text-ed-warn">Approximate expression</span>
          )}
          {entry.equation.latex ? (
            <div role="math" aria-label={entry.equation.displayText ?? entry.equation.latex.source}>
              <RichTextView
                value={serialiseRichText([{ text: entry.equation.latex.source, display: true }])}
              />
            </div>
          ) : (
            <p className="whitespace-pre-wrap wrap-anywhere">
              {entry.equation.displayText ?? "No readable expression"}
            </p>
          )}
        </div>
      );
  }
}

export function VisualPreview({
  sourceId,
  asset,
  caption,
}: {
  sourceId: string;
  asset: SourceVisualAsset;
  caption?: string;
}) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void requestVisualPreview(sourceId, asset, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [sourceId, asset, attempt]);

  if (error)
    return (
      <div>
        <p role="alert" className="text-sm text-ed-danger">
          {error}
        </p>
        <Button
          compact
          onClick={() => {
            setError("");
            setUrl(undefined);
            setAttempt((n) => n + 1);
          }}
        >
          Retry preview
        </Button>
      </div>
    );
  if (!url)
    return (
      <p role="status" className="text-sm text-ed-ink-3">
        Loading visual preview…
      </p>
    );
  return (
    <img
      src={url}
      alt={caption || "Extracted document image"}
      className="max-h-64 object-contain"
      onError={() => setError("Visual preview could not be displayed.")}
    />
  );
}
