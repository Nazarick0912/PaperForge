import type { SlideVisual } from "@paperforge/shared";
import type { Evidence } from "./slide-evidence.js";
import { measurementSupport } from "./slide-precision.js";

export function visualMeasurementsSupported(
  visual: SlideVisual,
  cited: { data: Partial<Evidence["data"]> }[],
) {
  if (!cited.length) return false;
  const supported = measurementSupport(cited, true);
  switch (visual.kind) {
    case "figure":
      return supported(visual.altText);
    case "maths":
      return supported(visual.block.latex);
    case "code":
      return supported(visual.block.text);
    case "diagram":
      return [...visual.labels, ...visual.links.flatMap(({ label }) => label ?? [])].every((text) =>
        supported(text),
      );
    case "chart":
      // `checkChart` ties the plotted values to their labels, which is stricter.
      return [visual.title, visual.xLabel, visual.yLabel, ...visual.categories].every(
        (text) => !text || supported(text),
      );
    case "table": {
      const units = visual.header.map((label) => /\(([%\p{L}°µ/²³]+)\)\s*$/u.exec(label)?.[1]);
      return (
        visual.header.every((text) => supported(text)) &&
        visual.rows.every((row) =>
          row.every((cell, i) => {
            // Compare a bare value with the unit the lecturer will see above it.
            const unit = units[i];
            const heading = { column: visual.header[i] ?? "", row: row.join(" ") };
            return unit &&
              /^(?:[≈~∼]\s*)?[-+−]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?$/u.test(cell.trim())
              ? supported(cell + " " + unit, heading)
              : supported(cell, heading);
          }),
        )
      );
    }
  }
}
