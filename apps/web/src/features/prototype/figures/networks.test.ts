// @vitest-environment node

import { expect, it } from "vitest";
import { networks, type NetworkId } from "./networks";
import { examBank } from "../data";

function links(id: NetworkId) {
  const { vertices, edges } = networks[id];
  return Object.keys(vertices).map((u) => ({
    u,
    neighbours: edges
      .flatMap(([a, b, w]) => (a === u ? [{ v: b, w }] : b === u ? [{ v: a, w }] : []))
      .sort((a, b) => a.v.localeCompare(b.v)),
  }));
}

function paths(id: NetworkId, changes: Record<string, number> = {}) {
  const graph = links(id);
  const paths: Record<string, number> = {};
  function visit(route: string, cost: number) {
    const u = route.at(-1)!;
    if (u === "F") paths[route] = cost;
    else
      for (const { v, w } of graph.find((n) => n.u === u)!.neighbours)
        if (!route.includes(v)) visit(route + v, cost + (changes[u + v] ?? changes[v + u] ?? w));
  }
  visit("A", 0);
  return paths;
}
function minCost(routes: Record<string, number>) {
  return Math.min(...Object.values(routes));
}
function tree(id: NetworkId, start: string, changes: Record<string, number> = {}) {
  const { vertices, edges } = networks[id];
  const seen = new Set([start]);
  const order: string[] = [];
  let cost = 0;
  while (seen.size < Object.keys(vertices).length) {
    const [a, b, w] = edges
      .map(([u, v, n]) => [u, v, changes[u + v] ?? changes[v + u] ?? n] as const)
      .filter(([u, v]) => seen.has(u) !== seen.has(v))
      .sort((x, y) => x[2] - y[2])[0]!;
    order.push(seen.has(a) ? a + b : b + a);
    seen.add(a);
    seen.add(b);
    cost += w;
  }
  return { order, cost };
}

it("recomputes courier, delivery and free-pass routes from the drawn edges", () => {
  const costs = paths("courier-routes");
  const fewest = Object.keys(costs).sort((a, b) => a.length - b.length || a.localeCompare(b))[0]!;
  expect(fewest).toBe("ABDF");
  expect(costs[fewest]).toBe(18);
  expect(costs["ACDGF"]).toBe(6);
  expect(minCost(costs)).toBe(6);
  const delivery = paths("delivery-fees");
  expect(delivery["ACBDF"]).toBe(10);
  expect(minCost(delivery)).toBe(10);
  expect(minCost(paths("delivery-fees", { BD: 9 }))).toBe(12);
  const rail = paths("rail-pass");
  expect(rail["ABDEF"]).toBe(8);
  expect(minCost(rail)).toBe(8);
  expect(networks["rail-pass"].edges).toContainEqual(["A", "B", 0]);
});
it("recomputes tree costs, cuts and the repair tie on the networks used for marking", () => {
  expect(tree("weighted-graph", "A").cost).toBe(17);
  expect(tree("site-links", "P")).toEqual({ order: ["PQ", "QR", "RS", "ST"], cost: 12 });
  expect(tree("ridge-links", "G")).toEqual({
    order: ["GF", "FE", "ED", "DC", "CB", "BA"],
    cost: 21,
  });
  expect(tree("ridge-links", "G", { CD: Infinity }).cost).toBe(23);
  expect(networks["repair-costs"].edges).toContainEqual(["D", "F", 9]);
  expect(tree("repair-costs", "A")).toEqual({ order: ["AC", "CB", "BD", "DE", "EF"], cost: 18 });
  expect(tree("repair-costs", "A", { DF: 7, EF: Infinity }).cost).toBe(18);
  expect(tree("repair-costs", "A", { DF: Infinity }).cost).toBe(18);
});
it("ties each numerical solution to its own diagram", () => {
  const expected: Record<string, [NetworkId, string]> = {
    "network-tie": ["bus-stops", "8+6+5=19"],
    a1: ["weighted-graph", "18 entries"],
    a5: ["courier-routes", "costs 6"],
    a6: ["delivery-fees", "cost 10"],
    a7: ["site-links", "=12"],
    a8: ["ridge-links", "=23"],
    a11: ["rail-pass", "5+3=8"],
    a12: ["repair-costs", "=18"],
  };
  for (const [id, [figure, cost]] of Object.entries(expected)) {
    const row = examBank("algorithms").find((q) => q.id === id)!;
    for (const q of [row, ...Object.values(row.variants)]) expect(q.figureId).toBe(figure);
    expect(
      row.variants.harder.parts.flatMap((p) => p.marking.map((m) => m.text)).join(" "),
    ).toContain(cost);
  }
  for (const { edges, vertices } of Object.values(networks)) {
    for (const [u, v] of edges) {
      const [x, y] = vertices[u]!,
        [a, b] = vertices[v]!;
      expect(Math.hypot(x - a, y - b)).toBeGreaterThan(60);
      for (const [px, py] of Object.values(vertices))
        expect(Math.hypot(px - (x + a) / 2, py - (y + b) / 2)).toBeGreaterThan(29);
    }
  }
});
