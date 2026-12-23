import type { SourceChartAxis, SourceSegmentEvidence } from "@paperforge/shared";

function join(values: (string | undefined)[], separator = " "): string {
  return values.filter(Boolean).join(separator);
}

function axisText(axis?: SourceChartAxis) {
  return join([axis?.label, axis?.unit, axis?.ticks?.join(", ")]);
}

// Project observations only. Compatibility text can repeat a full warning block per line.
export function compactText(text: string, evidence?: SourceSegmentEvidence): string {
  switch (evidence?.kind) {
    case undefined:
    case "text":
      return evidence?.recoveredText ?? text;
    case "equation": {
      const { displayText, latex, nativeRepresentation, isApproximate } = evidence.equation;
      return join([
        isApproximate ? "≈" : undefined,
        displayText ?? latex?.source ?? nativeRepresentation?.source,
      ]);
    }
    case "table": {
      const { caption, cells } = evidence.table;
      const rows = new Map<number, string[]>();
      for (const cell of [...cells].sort((a, b) => a.row - b.row || a.column - b.column)) {
        const row = rows.get(cell.row) ?? [];
        row.push(
          cell.content.state === "text"
            ? cell.content.text
            : cell.content.state === "empty"
              ? ""
              : "…",
        );
        rows.set(cell.row, row);
      }
      return join([caption, ...Array.from(rows.values(), (row) => row.join(" | "))], "\n");
    }
    case "figure": {
      const { caption, visibleLabels, components, relationships } = evidence.figure;
      const labels = new Map(components.map((c) => [c.id, c.label]));
      return join(
        [
          caption,
          ...new Set([
            ...visibleLabels,
            ...components.map((c) =>
              join([c.label, c.kind, c.approximateValue && "≈ " + c.approximateValue]),
            ),
          ]),
          ...relationships.map((r) =>
            join([
              labels.get(r.fromComponentId),
              r.isApproximate ? "≈" : "",
              r.label,
              r.direction,
              labels.get(r.toComponentId),
            ]),
          ),
        ],
        "\n",
      );
    }
    case "chart": {
      const chart = evidence.chart;
      return join(
        [
          chart.title,
          axisText(chart.xAxis),
          axisText(chart.yAxis),
          chart.categories?.join(", "),
          chart.seriesLabels?.join(", "),
          ...chart.observedValues.map((p) =>
            join([
              p.series,
              p.category,
              p.precision === "exact" ? join([p.valueText, p.unit]) : "≈ " + p.estimate,
            ]),
          ),
          ...(chart.trends ?? []),
        ],
        "\n",
      );
    }
  }
}
