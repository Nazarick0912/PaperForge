import type { Evidence } from "./slide-evidence.js";

// Keep number spellings as strings. Never turn 1.20 into 1.2 or use table
// coordinates, warning indexes, chart axes or extraction notes as measurements.
const numberPattern = /(?<![\p{L}\d])[-+−]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?(?:\s*%)?/gu;

export function supportedMeasurements(lines: string[], cited: Evidence[]) {
  if (
    !cited.some(
      ({ data }) =>
        data.chart ||
        data.table ||
        data.uncertain ||
        data.losses ||
        data.limitations ||
        data.origin === "ai" ||
        data.partial ||
        data.equation?.isApproximate ||
        data.figure,
    )
  )
    return true;

  const values = new Map<string, Set<string>>();
  const estimates = new Set<string>();
  function record(text: string, uncertain: boolean, unit = "") {
    for (const match of text.matchAll(numberPattern)) {
      const value = match[0].replace(/\s+%$/u, "%");
      const units = values.get(value) ?? new Set<string>();
      units.add(unit);
      values.set(value, units);
      if (uncertain) estimates.add(value);
    }
  }

  for (const { data } of cited) {
    const uncertain = Boolean(data.uncertain || data.limitations || data.losses);
    if (data.text) record(data.text, uncertain || data.origin === "ai");
    if (data.table) {
      for (const { content, role } of data.table.cells) {
        if (content.state !== "text" || role === "header") continue;
        const unit = /^[-+−]?\d+(?:[.,]\d+)*\s*([\p{L}°µ/²³]+)$/u.exec(content.text.trim())?.[1];
        record(content.text, uncertain, unit);
      }
    }
    if (data.chart) {
      for (const point of data.chart.observedValues) {
        if (point.precision === "approximate") record(point.estimate, true);
        else {
          const unit = point.unit ?? data.chart.yAxis?.unit;
          const value =
            unit === "%" && !point.valueText.endsWith("%")
              ? point.valueText + "%"
              : point.valueText;
          record(value, uncertain, unit && !value.endsWith(unit) ? unit : "");
        }
      }
    }
    if (data.figure) {
      for (const component of data.figure.components) {
        if (component.approximateValue) record(component.approximateValue, true);
      }
    }
    if (data.equation) {
      const approximate = uncertain || !!data.equation.isApproximate;
      record(data.equation.displayText ?? "", approximate);
      record(data.equation.latex?.source ?? "", approximate);
    }
  }
  return lines.every((line) => {
    for (const match of line.matchAll(numberPattern)) {
      const value = match[0].replace(/\s+%$/u, "%");
      const units = values.get(value);
      if (!units || (estimates.has(value) && !line.slice(0, match.index).trimEnd().endsWith("≈")))
        return false;
      const after = line.slice(match.index + match[0].length).trimStart();
      if (
        ![...units].some(
          (unit) =>
            !unit || (after.startsWith(unit) && !/^[\p{L}²³/]/u.test(after.slice(unit.length))),
        )
      )
        return false;
    }
    return true;
  });
}
