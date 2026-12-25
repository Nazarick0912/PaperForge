import { useEffect, useId, useState, type CSSProperties } from "react";
import katex from "katex";
import {
  slidePresentation,
  tableLayout,
  diagramLayout,
  type SlidePage,
  type SlideMaths,
  type SlideThemeId,
  type SourceReference,
  type VisualRect,
} from "@paperforge/shared";
import { requestSource } from "../../lib/api/sources";
import { SourceFigure } from "./SourceFigure";

type Area = NonNullable<SlidePage["visual"]>;
const pt = (n: number) => n / 9.6 + "cqw";
function box({ x, y, width, height }: VisualRect): CSSProperties {
  return { position: "absolute", left: pt(x), top: pt(y), width: pt(width), height: pt(height) };
}
export function measureEquation({ block }: SlideMaths) {
  return slidePresentation.readEquation(block.latex, katex.renderToString, (xml) =>
    new DOMParser()
      .parseFromString(xml, "application/xml")
      .getElementsByTagName("semantics")
      .item(0),
  );
}
export function EquationPreview({ visual, size }: { visual: SlideMaths; size?: number }) {
  try {
    measureEquation(visual);
    const html = katex.renderToString(visual.block.latex, {
      displayMode: true,
      trust: false,
      strict: "error",
      maxExpand: 500,
      maxSize: 10,
    });
    return (
      <div
        style={{ fontSize: size ? pt(size / 1.21) : "1.15rem" }}
        className="[&_.katex-display]:m-0"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch (e) {
    return (
      <span role="alert" className="text-sm">
        {e instanceof Error ? e.message : "Check the formula."}
      </span>
    );
  }
}
export async function loadCitation(
  refs: SourceReference[],
  rect: VisualRect,
  theme: SlideThemeId,
  signal: AbortSignal,
) {
  const docs = await Promise.all(
    [...new Set(refs.map((r) => r.documentId.toLowerCase()))].map(
      async (id) => (await requestSource(id, signal)).source,
    ),
  );
  const lines = slidePresentation.citationLines(
    refs,
    docs,
    rect.width,
    slidePresentation.themes[theme].body.label,
  );
  if (!lines) throw new Error("A cited source is unavailable.");
  if (lines.length > 2)
    throw new Error("The citations need more space. Reduce the number of sources.");
  return lines.join("\n");
}
function Credit({
  onCitation,
  refs,
  rect,
  theme,
}: {
  onCitation?: (text: string) => void;
  refs: SourceReference[];
  rect: VisualRect;
  theme: SlideThemeId;
}) {
  const key = JSON.stringify(refs);
  const [text, setText] = useState("");
  const { width } = rect;
  useEffect(() => {
    const controller = new AbortController();
    void loadCitation(
      JSON.parse(key),
      { x: 0, y: 0, width: Number.MAX_SAFE_INTEGER, height: 32 },
      theme,
      controller.signal,
    ).then(
      (value) => {
        if (controller.signal.aborted) return;
        setText(value);
        onCitation?.(value);
      },
      () => {
        if (!controller.signal.aborted) setText("Check the slide sources.");
      },
    );
    return () => controller.abort();
  }, [key, theme, onCitation]);
  const lines = slidePresentation.wrapCitation(
    text,
    width,
    slidePresentation.themes[theme].body.label,
  );
  return (
    <div
      style={{
        ...box(rect),
        fontSize: pt(12),
        lineHeight: 1.2,
        whiteSpace: "pre",
        textAlign: "center",
      }}
    >
      {lines.length > 2 ? "Check the slide sources." : lines.join("\n")}
    </div>
  );
}

function Picture({ area, theme }: { area: Area; theme: SlideThemeId }) {
  const id = useId();
  const { visual, size } = area;
  const { accent, tint, background, foreground, body } = slidePresentation.themes[theme];
  const centered: CSSProperties = {
    ...box(area),
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: pt(16),
    lineHeight: 1.25,
  };
  if (area.error) return <div style={centered}>{area.error}</div>;
  switch (visual.kind) {
    case "figure":
      return (
        <div style={centered}>
          <SourceFigure figure={visual} natural />
        </div>
      );
    case "maths":
      return (
        <div style={centered}>
          <EquationPreview visual={visual} size={size} />
        </div>
      );
    case "code": {
      const layout = slidePresentation.codeLayout(visual.block.text, area)!;
      return (
        <pre
          style={{
            ...box({
              ...area,
              y: area.y + (area.height - layout.height) / 2,
              height: layout.height,
            }),
            fontFamily: "Consolas, monospace",
            padding: pt(14) + " " + pt(16),
            color: foreground,
            background: tint,
            fontSize: pt(size),
            lineHeight: pt(layout.lineHeight),
            margin: 0,
          }}
        >
          {layout.lines.join("\n")}
        </pre>
      );
    }
    case "table": {
      const layout = tableLayout(visual, area, body.label)!;
      return (
        <table
          style={{
            ...box({ ...area, y: layout.y, height: layout.height }),
            tableLayout: "fixed",
            fontSize: pt(size),
            lineHeight: 1.2,
            borderCollapse: "collapse",
          }}
        >
          <tbody>
            {[visual.header, ...visual.rows].map((row, i) => {
              const Cell = i ? "td" : "th";
              return (
                <tr key={i} style={{ height: pt(layout.heights[i]!) }}>
                  {row.map((cell, j) => (
                    <Cell
                      key={j}
                      style={{
                        background: i ? tint : accent,
                        color: i ? foreground : background,
                        paddingInline: pt(layout.padX),
                        border: pt(1) + " solid " + background,
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                        textAlign: "left",
                        verticalAlign: "middle",
                      }}
                    >
                      {cell}
                    </Cell>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      );
    }
    case "diagram": {
      const { boxes } = diagramLayout(visual, area, body.label)!;
      const both = visual.structure === "cycle" && boxes.length === 2;
      const marker = "url(#" + id + ")";
      return (
        <>
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-0 size-full"
            viewBox="0 0 960 540"
          >
            <defs>
              <marker
                id={id}
                markerWidth="5"
                markerHeight="5"
                refX="5"
                refY="2.5"
                orient="auto-start-reverse"
              >
                <path d="M0 0 L5 2.5 L0 5Z" fill={accent} />
              </marker>
            </defs>
            {visual.links.map(({ from, to }, i) => {
              if (both && i) return null;
              const { x1, y1, x2, y2 } = slidePresentation.connection(boxes[from]!, boxes[to]!);
              return (
                <line
                  key={i}
                  x1={x1}
                  x2={x2}
                  y1={y1}
                  y2={y2}
                  stroke={accent}
                  strokeWidth={3}
                  markerEnd={marker}
                  markerStart={both ? marker : undefined}
                />
              );
            })}
          </svg>
          {boxes.map((rect, i) => (
            <div
              key={i}
              style={{
                ...centered,
                ...box(rect),
                textAlign: "center",
                background: accent,
                color: background,
                fontSize: pt(size),
                paddingInline: pt(8),
                overflowWrap: "anywhere",
                whiteSpace: "pre-wrap",
              }}
            >
              {visual.labels[i]}
            </div>
          ))}
        </>
      );
    }
  }
}
export function VisualPreview({
  onCitation,
  area,
  theme,
  refs,
  hidePicture,
}: {
  onCitation?: (text: string) => void;
  area: Area;
  theme: SlideThemeId;
  refs: SourceReference[];
  hidePicture?: boolean;
}) {
  return (
    <>
      {!hidePicture && <Picture area={area} theme={theme} />}
      {area.citation && (
        <Credit onCitation={onCitation} refs={refs} rect={area.citation} theme={theme} />
      )}
    </>
  );
}
