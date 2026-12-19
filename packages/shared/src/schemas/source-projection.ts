import {
  SourceSegmentEvidenceSchema,
  SourceTableSchema,
  type SourceChartAxis,
  type SourceChartObservation,
  type SourceEquation,
  type SourceFigureObservation,
  type SourceSegmentEvidence,
  type SourceTable,
  type SourceTableCell,
} from "./source-ingestion.js";

export interface ProjectSourceSegmentTextOptions {
  /**
   * Required when projecting `kind: "text"` with `origin: "native"` because native
   * plain text is stored authoritatively in canonical `segment.text` without duplication.
   */
  readonly nativeSegmentText?: string;
}

function encodeStringLiteral(value: string): string {
  return JSON.stringify(value);
}

function formatEvidenceHeader(evidence: SourceSegmentEvidence): string[] {
  const originLabel = evidence.origin === "ai" ? "AI" : "NATIVE";
  const lines: string[] = [`[SOURCE: ${originLabel} | KIND: ${evidence.kind}]`];

  if (evidence.uncertainty !== undefined) {
    lines.push(`[UNCERTAINTY: ${evidence.uncertainty.level}]`);
    for (const note of evidence.uncertainty.notes) {
      lines.push(`- ${encodeStringLiteral(note)}`);
    }
  }

  if (evidence.limitations !== undefined) {
    lines.push("[LIMITATIONS]");
    for (const limitation of evidence.limitations) {
      lines.push(`- ${encodeStringLiteral(limitation)}`);
    }
  }

  if (evidence.extractionLosses !== undefined) {
    lines.push("[EXTRACTION-LOSS]");
    for (const loss of evidence.extractionLosses) {
      lines.push(`- reason=${loss.reason} explanation=${encodeStringLiteral(loss.explanation)}`);
    }
  }

  return lines;
}

function compareCellsRowMajor(left: SourceTableCell, right: SourceTableCell): number {
  if (left.row !== right.row) {
    return left.row - right.row;
  }
  return left.column - right.column;
}

function formatTableBodyLines(table: SourceTable): string[] {
  const lines: string[] = [`[TABLE rows=${table.rowCount} cols=${table.columnCount}]`];

  if (table.caption !== undefined) {
    lines.push(`caption: ${encodeStringLiteral(table.caption)}`);
  }

  const orderedCells = [...table.cells].sort(compareCellsRowMajor);
  for (const cell of orderedCells) {
    let encodedValue: string;
    switch (cell.content.state) {
      case "text":
        encodedValue = encodeStringLiteral(cell.content.text);
        break;
      case "empty":
        encodedValue = "<EMPTY>";
        break;
      case "unreadable":
        encodedValue = "<UNREADABLE>";
        break;
    }

    lines.push(
      `r${cell.row}c${cell.column} span=${cell.rowSpan}x${cell.columnSpan} role=${cell.role} value=${encodedValue}`,
    );
  }

  return lines;
}

function formatEquationBodyLines(equation: SourceEquation): string[] {
  const approximate = equation.isApproximate === true ? "true" : "false";
  const lines: string[] = [`[EQUATION approximate=${approximate}]`];

  if (equation.displayText !== undefined) {
    lines.push(`display: ${encodeStringLiteral(equation.displayText)}`);
  }
  if (equation.latex !== undefined) {
    lines.push(
      `latex (${equation.latex.derivation}): ${encodeStringLiteral(equation.latex.source)}`,
    );
  }
  if (equation.nativeRepresentation !== undefined) {
    lines.push(
      `native (${equation.nativeRepresentation.format}): ${encodeStringLiteral(equation.nativeRepresentation.source)}`,
    );
  }

  return lines;
}

function formatFigureBodyLines(figure: SourceFigureObservation): string[] {
  const lines: string[] = ["[FIGURE]"];

  if (figure.caption !== undefined) {
    lines.push(`caption: ${encodeStringLiteral(figure.caption)}`);
  }
  if (figure.visibleLabels.length > 0) {
    lines.push(`visible-labels: ${figure.visibleLabels.map(encodeStringLiteral).join(", ")}`);
  }
  if (figure.components.length > 0) {
    lines.push("components:");
    for (const component of figure.components) {
      let entry = `- id=${encodeStringLiteral(component.id)} label=${encodeStringLiteral(component.label)}`;
      if (component.kind !== undefined) {
        entry += ` kind=${encodeStringLiteral(component.kind)}`;
      }
      if (component.approximateValue !== undefined) {
        entry += ` approx=${encodeStringLiteral(component.approximateValue)}`;
      }
      lines.push(entry);
    }
  }
  if (figure.relationships.length > 0) {
    lines.push("relationships:");
    for (const relationship of figure.relationships) {
      let entry = `- from=${encodeStringLiteral(relationship.fromComponentId)} to=${encodeStringLiteral(relationship.toComponentId)} direction=${relationship.direction}`;
      if (relationship.label !== undefined) {
        entry += ` label=${encodeStringLiteral(relationship.label)}`;
      }
      if (relationship.isApproximate === true) {
        entry += " approximate=true";
      }
      lines.push(entry);
    }
  }
  if (figure.unreadableElements !== undefined) {
    lines.push("unreadable-elements:");
    for (const item of figure.unreadableElements) {
      lines.push(`- ${encodeStringLiteral(item)}`);
    }
  }

  return lines;
}

function formatChartAxis(axisName: "x-axis" | "y-axis", axis: SourceChartAxis): string {
  let line = `${axisName}: scale=${axis.scaleAvailable ? "available" : "unavailable"}`;
  if (axis.label !== undefined) {
    line += ` label=${encodeStringLiteral(axis.label)}`;
  }
  if (axis.unit !== undefined) {
    line += ` unit=${encodeStringLiteral(axis.unit)}`;
  }
  if (axis.ticks !== undefined) {
    line += ` ticks=[${axis.ticks.map(encodeStringLiteral).join(", ")}]`;
  }
  return line;
}

function formatChartBodyLines(chart: SourceChartObservation): string[] {
  const lines: string[] = [`[CHART type=${chart.chartType}]`];

  if (chart.title !== undefined) {
    lines.push(`title: ${encodeStringLiteral(chart.title)}`);
  }
  if (chart.xAxis !== undefined) {
    lines.push(formatChartAxis("x-axis", chart.xAxis));
  }
  if (chart.yAxis !== undefined) {
    lines.push(formatChartAxis("y-axis", chart.yAxis));
  }
  if (chart.categories !== undefined) {
    lines.push(`categories: ${chart.categories.map(encodeStringLiteral).join(", ")}`);
  }
  if (chart.seriesLabels !== undefined) {
    lines.push(`series: ${chart.seriesLabels.map(encodeStringLiteral).join(", ")}`);
  }
  if (chart.observedValues.length > 0) {
    lines.push("observed-values:");
    for (const point of chart.observedValues) {
      if (point.precision === "exact") {
        let entry = `- exact category=${encodeStringLiteral(point.category)}`;
        if (point.series !== undefined) {
          entry += ` series=${encodeStringLiteral(point.series)}`;
        }
        entry += ` value=${encodeStringLiteral(point.valueText)}`;
        if (point.unit !== undefined) {
          entry += ` unit=${encodeStringLiteral(point.unit)}`;
        }
        lines.push(entry);
      } else {
        let entry = `- approximate category=${encodeStringLiteral(point.category)}`;
        if (point.series !== undefined) {
          entry += ` series=${encodeStringLiteral(point.series)}`;
        }
        entry += ` estimate=${encodeStringLiteral(point.estimate)} basis=${encodeStringLiteral(point.basis)}`;
        lines.push(entry);
      }
    }
  }
  if (chart.trends !== undefined) {
    lines.push("trends:");
    for (const trend of chart.trends) {
      lines.push(`- ${encodeStringLiteral(trend)}`);
    }
  }

  return lines;
}

/**
 * Internal pre-validated formatter used by `SourceDocumentSchema` cross-field checks
 * to avoid re-running `SourceSegmentEvidenceSchema.parse` twice during document validation.
 */
export function formatValidatedSegmentEvidenceText(
  evidence: SourceSegmentEvidence,
  nativeSegmentText?: string,
): string {
  if (evidence.kind === "text") {
    if (evidence.origin === "native") {
      if (typeof nativeSegmentText !== "string" || nativeSegmentText.trim().length === 0) {
        throw new TypeError(
          'Projecting native text evidence requires non-whitespace "nativeSegmentText"',
        );
      }
      return nativeSegmentText;
    }

    if (evidence.recoveredText === undefined) {
      throw new TypeError('Projecting AI-recovered text evidence requires "recoveredText"');
    }

    const lines = formatEvidenceHeader(evidence);
    lines.push("[TEXT]");
    return `${lines.join("\n")}\n${evidence.recoveredText}`;
  }

  const lines = formatEvidenceHeader(evidence);
  switch (evidence.kind) {
    case "table":
      lines.push(...formatTableBodyLines(evidence.table));
      break;
    case "equation":
      lines.push(...formatEquationBodyLines(evidence.equation));
      break;
    case "figure":
      lines.push(...formatFigureBodyLines(evidence.figure));
      break;
    case "chart":
      lines.push(...formatChartBodyLines(evidence.chart));
      break;
  }

  return lines.join("\n");
}

/**
 * Pure, deterministic, runtime-independent row-major table projection.
 * Uses JSON string literals for text cells and unquoted `<EMPTY>` / `<UNREADABLE>`
 * tokens so literal strings such as `"[UNREADABLE]"` never collide with cell states.
 */
export function projectSourceTableText(table: SourceTable): string {
  const validated = SourceTableSchema.parse(table);
  return formatTableBodyLines(validated).join("\n");
}

/**
 * Pure, deterministic, runtime-independent compatibility text projection for
 * structured `SourceSegmentEvidence` (PF42-D04).
 *
 * Framing & trust boundary (OBS-P04-005):
 * - Compatibility text is educational content for text-only consumers, NOT an authenticated
 *   metadata transport. Trusted extraction origin, uncertainty, extraction losses, and
 *   provenance come exclusively from validated structured evidence metadata.
 * - Native text preserves `options.nativeSegmentText` verbatim without escaping or rewriting,
 *   even if source text contains marker-like strings.
 * - For AI-recovered text, `[TEXT]` marks the start of the opaque recovered-text body;
 *   marker-like strings inside that body remain untrusted source content and must never be
 *   recursively parsed as trusted application control metadata.
 * - Optional interpretations, auxiliary content, and raw provider metadata are excluded.
 * - Never mutates caller-supplied inputs.
 */
export function projectSourceSegmentText(
  evidence: SourceSegmentEvidence,
  options?: ProjectSourceSegmentTextOptions,
): string {
  const validated = SourceSegmentEvidenceSchema.parse(evidence);
  return formatValidatedSegmentEvidenceText(validated, options?.nativeSegmentText);
}
