import { networks, type NetworkId } from "./networks";
import type { ReactNode } from "react";
import type { FigureId } from "../types";

export const figureTitles: Record<FigureId, string> = {
  "weighted-graph": "Weighted campus network",
  "bus-stops": "Bus travel times in minutes",
  "courier-routes": "Courier routes",
  "delivery-fees": "Delivery fees",
  "site-links": "Five construction sites",
  "ridge-links": "Ridge links",
  "rail-pass": "Fares with a rail pass",
  "repair-costs": "Network after repairs",
  "mst-result": "Minimum spanning tree",
  "binary-search-tree": "Binary search tree",
  "growth-rates": "Growth of operation counts",
  eigenvectors: "An eigenvector and its image",
  "unit-square-transform": "Linear image of the unit square",
  "membrane-mosaic": "Fluid mosaic membrane",
  "michaelis-menten": "Michaelis–Menten kinetics",
  "osmosis-cells": "Osmosis in animal cells",
  "market-equilibrium": "Supply and demand",
  "demand-elasticity": "Elastic and inelastic demand",
};

type Point = [number, number];
function label(
  x: number,
  y: number,
  text: string,
  anchor: "start" | "middle" | "end" = "middle",
  size = 16,
) {
  return (
    <text
      x={x}
      y={y}
      textAnchor={anchor}
      dy=".34em"
      fill="currentColor"
      stroke="none"
      fontSize={size}
    >
      {text}
    </text>
  );
}
function line([x1, y1]: Point, [x2, y2]: Point) {
  return <line {...{ x1, y1, x2, y2 }} />;
}
function arrow([x, y]: Point, [u, v]: Point, size = 7) {
  const angle = Math.atan2(v - y, u - x);
  return (
    <g>
      {line([x, y], [u - size * Math.cos(angle), v - size * Math.sin(angle)])}
      <path
        transform={"translate(" + u + " " + v + ") rotate(" + (angle * 180) / Math.PI + ")"}
        d={"M0 0 L-" + size + " " + size / 2 + " v-" + size + "Z"}
        fill="currentColor"
        stroke="none"
      />
    </g>
  );
}
function dot(x: number, y: number, r = 3) {
  return <circle cx={x} cy={y} r={r} stroke="none" fill="currentColor" />;
}
function node([x, y]: Point, text: string, r: number) {
  return (
    <g key={text}>
      <circle cx={x} cy={y} r={r} fill="currentColor" fillOpacity=".055" />
      {label(x, y, text, "middle", 18)}
    </g>
  );
}

function link([x, y]: Point, [u, v]: Point, r: number, weight?: number) {
  const distance = Math.hypot(u - x, v - y);
  const at = (d: number): Point => [x + ((u - x) * d) / distance, y + ((v - y) * d) / distance];
  if (weight === undefined) return line(at(r), at(distance - r));
  const gap = weight >= 10 ? 14 : 11;
  return (
    <>
      {line(at(r), at(distance / 2 - gap))}
      {label(...at(distance / 2), String(weight), "middle", 17)}
      {line(at(distance / 2 + gap), at(distance - r))}
    </>
  );
}
const minimumTree = new Set(["BC", "AC", "DE", "BD", "DF"]);
function graph(id: NetworkId, tree = false) {
  const { vertices, edges } = networks[id];
  const radius = 17;
  return (
    <>
      {edges.map(([a, b, w]) =>
        tree && !minimumTree.has(a + b) ? null : (
          <g key={a + b}>{link(vertices[a]!, vertices[b]!, radius, w)}</g>
        ),
      )}
      {Object.entries(vertices).map(([name, p]) => node(p, name, radius))}
    </>
  );
}
function searchTree() {
  const keys = [8, 4, 12, 2, 6, 10, 14];
  const points = keys.map((_, i): Point => {
    const depth = Math.floor(Math.log2(i + 1));
    const width = 300 / 2 ** depth;
    return [(i + 1.5 - 2 ** depth) * width, 23 + 67 * depth];
  });
  return (
    <>
      {points.map((p, i) => (
        <g key={i}>
          {i > 0 && link(points[Math.floor((i - 1) / 2)]!, p, 18)}
          {node(p, String(keys[i]), 18)}
        </g>
      ))}
    </>
  );
}

const guides = { strokeDasharray: "4 4", opacity: 0.64 };
function axes(xName: string, yName: string, x = 36, y = 152) {
  return (
    <>
      {arrow([x, y], [280, y])}
      {arrow([x, y], [x, 9])}
      {label(289, y, xName)}
      {label(x + 10, 10, yName, "start")}
    </>
  );
}
function curve(start: number, end: number, point: (v: number) => Point) {
  return (
    <polyline
      points={Array.from({ length: 161 }, (_, i) =>
        point(start + ((end - start) * i) / 160).join(","),
      ).join(" ")}
    />
  );
}
function growth() {
  const px = (n: number) => 34 + 23 * n;
  const py = (v: number) => 152 - 2.1 * v;
  return (
    <>
      {axes("n", "f", 34)}
      {[1, 4, 8].map((v) => (
        <g key={v}>{label(px(v), 168, String(v))}</g>
      ))}
      {[16, 32, 64].map((n) => (
        <g key={n}>
          {label(25, py(n), String(n), "end")}
          <g opacity=".18">{line([34, py(n)], [241, py(n)])}</g>
        </g>
      ))}
      {curve(1, 8, (n) => [px(n), py(n * n)])}
      {curve(1, 8, (n) => [px(n), py(n)])}
      <g strokeDasharray="4 3">{curve(1, 8, (n) => [px(n), py(Math.log2(n))])}</g>
      {label(246, 19, "n²", "start")}
      {label(242, py(8), "n", "start")}
      {line([218, py(8)], [236, py(8)])}
      {label(264, 169, "log₂ n")}
      {line([218, py(3)], [245, 159])}
    </>
  );
}
function plane(square: boolean, question: boolean) {
  const step = 44;
  const xy = (x: number, y: number): Point => [77 + x * step, 150 - y * step];
  const v = xy(1, 1);
  const av = xy(3, 3);
  return (
    <>
      {axes("x", "y", 77, 150)}
      {[1, 2, 3].map((i) => (
        <g key={i}>
          <g opacity=".18">
            {line(xy(i === 3 ? 0.6 : 0, i), xy(3, i))}
            {line(xy(i, 0), xy(i, 3))}
          </g>
          {label(xy(i, 0)[0], 166, String(i))}
          {label(64, xy(0, i)[1], String(i))}
        </g>
      ))}
      {label(64, 166, "0")}
      {square ? (
        <>
          <polygon
            points={[
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 1],
            ]
              .map(([x, y]) => xy(2 * x! + y!, y!).join(","))
              .join(" ")}
            fill="currentColor"
            fillOpacity=".14"
          />
          <rect
            x="77"
            y={v[1]}
            width={step}
            height={step}
            strokeDasharray="5 4"
            strokeWidth="1.5"
          />
          {!question && label(96, 83, "(1, 1)")}
          {!question && label(235, 83, "(3, 1)")}
          {!question && line([108, 93], v)}
          {!question && line([223, 93], xy(3, 1))}
          {dot(...v)}
          {dot(...xy(3, 1))}
          {dot(...xy(2, 0))}
        </>
      ) : (
        <>
          {!question && arrow(v, av, 10)}
          {arrow(xy(0, 0), v, 10)}
          {label(v[0] - 15, v[1] - 10, "v", "end", 18)}
          {!question && label(av[0] + 10, av[1] + 4, "Av", "start", 18)}
        </>
      )}
    </>
  );
}
function kinetics(question: boolean) {
  const x = (s: number) => 47 + 25 * s;
  const y = (v: number) => 150 - 116 * v;
  return (
    <>
      {axes("", "v", 47, 150)}
      {!question && (
        <g {...guides}>
          {line([47, y(1)], [264, y(1)])}
          {line([47, y(0.5)], [x(1), y(0.5)])}
          {line([x(1), y(0.5)], [x(1), 150])}
        </g>
      )}
      {curve(0, 8.7, (s) => [x(s), y(s / (1 + s))])}
      {!question && label(39, y(1), "Vₘₐₓ", "end", 15)}
      {!question && label(39, y(0.5), "½Vₘₐₓ", "end", 13)}
      {!question && label(x(1), 167, "Kₘ")}
      {label(277, 167, "[S]")}
      {!question && dot(x(1), y(0.5))}
    </>
  );
}
function market(elastic: boolean, question: boolean) {
  const point = (q: number, p: number): Point => [36 + 1.88 * q, 152 - 2.15 * p];
  return (
    <>
      {axes("Q", "P")}
      {!question && (
        <>
          <g {...guides}>
            {line(point(0, 30), point(60, 30))}
            {line(point(60, 30), point(60, 0))}
          </g>
          {label(25, point(0, 30)[1], "30", "end")}
          {label(point(60, 0)[0], 167, "60")}
        </>
      )}
      {label(25, 167, "0", "end")}
      {elastic ? (
        <>
          {line(point(0, 45), point(120, 15))}
          {line(point(30, 60), point(90, 0))}
          {label(273, 119, "A")}
          {label(82, 20, "B")}
        </>
      ) : (
        <>
          {line(point(0, 60), point(120, 0))}
          {line(point(0, 0), point(120, 60))}
          {label(272, 17, "S")}
          {label(263, 130, "D")}
          {!question && label(132, 66, "E")}
          {label(25, 23, "60", "end")}
          {label(261, 167, "120")}
        </>
      )}
      {!question && dot(...point(60, 30), 3.6)}
    </>
  );
}
function membrane(question: boolean) {
  return (
    <>
      {[1, -1].map((sign) => (
        <g key={sign} transform={"translate(0 91) scale(1 " + sign + ")"}>
          {Array.from({ length: 16 }, (_, i) => 15 + i * 18)
            .filter((x) => x < 165 || x > 225)
            .map((x, i) => (
              <g key={x} transform={"translate(" + x + " 0)"}>
                <circle cy="32" r="7.5" fill="currentColor" fillOpacity=".14" />
                <path d={i % 3 === 0 ? "M-3 25 V4 M3 25 V14 L7 9 V4" : "M-3 25 V4 M3 25 V4"} />
              </g>
            ))}
        </g>
      ))}
      {[1, -1].map((sign) => (
        <path
          key={sign}
          transform={"translate(195 91) scale(" + sign + " 1)"}
          d="M12 -47 Q27 -51 23 -28 Q18 -1 24 30 Q28 52 11 47 Q3 44 7 25 Q11 0 6 -26 Q1 -44 12 -47Z"
          fill="currentColor"
          fillOpacity=".24"
        />
      ))}
      {!question && (
        <>
          {label(65, 17, "Polar heads")}
          {line([65, 30], [71, 51])}
          {label(222, 17, "Channel")}
          {line([213, 29], [205, 42])}
          {label(98, 165, "Lipid tails")}
          {line([83, 151], [42, 138])}
          {line([42, 138], [42, 96])}
          {arrow([195, 57], [195, 130])}
          {dot(195, 48)}
          {dot(195, 144)}
        </>
      )}
    </>
  );
}
function osmosis(question: boolean) {
  return (
    <>
      {[42, 32, 23].map((size, i) => {
        const r = question ? 32 : size;
        const x = 50 + i * 100;
        return (
          <g key={i}>
            {label(x, 19, ["Hypotonic", "Isotonic", "Hypertonic"][i]!, "middle", 16)}
            <circle cx={x} cy="92" r={r} fill="currentColor" fillOpacity=".07" />
            <circle cx={x} cy="92" r="10" fill="currentColor" fillOpacity=".16" />
            {!question &&
              [1, -1].map((sign) => {
                const outside: Point = [x, 92 + sign * 57];
                const inside: Point = [x, 92 + sign * (r - 9)];
                return (
                  <g key={sign}>
                    {i === 0 || (i === 1 && sign === 1)
                      ? arrow(outside, inside)
                      : arrow(inside, outside)}
                  </g>
                );
              })}
            {!question && label(x, 166, ["Swells", "Stable", "Shrinks"][i]!)}
          </g>
        );
      })}
    </>
  );
}
function drawing(id: FigureId, question: boolean): ReactNode {
  switch (id) {
    case "weighted-graph":
    case "bus-stops":
    case "courier-routes":
    case "delivery-fees":
    case "site-links":
    case "ridge-links":
    case "rail-pass":
    case "repair-costs":
      return graph(id);
    case "mst-result":
      return graph("weighted-graph", !question);
    case "binary-search-tree":
      return searchTree();
    case "growth-rates":
      return growth();
    case "eigenvectors":
      return plane(false, question);
    case "unit-square-transform":
      return plane(true, question);
    case "membrane-mosaic":
      return membrane(question);
    case "michaelis-menten":
      return kinetics(question);
    case "osmosis-cells":
      return osmosis(question);
    case "market-equilibrium":
      return market(false, question);
    case "demand-elasticity":
      return market(true, question);
  }
}

export function Figure({
  id,
  question = false,
  title = question ? "Question diagram" : figureTitles[id],
  className,
}: {
  id: FigureId;
  question?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 300 182"
      width="100%"
      style={{ aspectRatio: "300 / 182" }}
      role="img"
      aria-label={title}
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
      fontFamily="system-ui, sans-serif"
      fontWeight="500"
    >
      <title>{title}</title>
      {drawing(id, question)}
    </svg>
  );
}
