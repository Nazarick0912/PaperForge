type Point = [number, number];
type Network = { vertices: Record<string, Point>; edges: [string, string, number][] };

// Positions are in the same 300 by 182 view box as the teaching diagrams.
function network(names: string, points: Point[], links: Record<string, number>): Network {
  const vertices = Object.fromEntries([...names].map((name, i) => [name, points[i]!]));
  const edges: Network["edges"] = Object.entries(links).map(([pair, cost]) => [
    pair[0]!,
    pair[1]!,
    cost,
  ]);
  return { vertices, edges };
}
export const networks = {
  "bus-stops": network(
    "ABCDE",
    [
      [33, 35],
      [33, 144],
      [155, 35],
      [155, 144],
      [268, 75],
    ],
    { AB: 8, AC: 3, BD: 6, CD: 4, DE: 5 },
  ),
  "weighted-graph": network(
    "ABCDEF",
    [
      [24, 90],
      [101, 25],
      [101, 155],
      [199, 25],
      [199, 155],
      [276, 90],
    ],
    { BC: 1, AC: 2, DE: 3, AB: 4, BD: 5, DF: 6, EF: 7, CD: 8, CE: 10 },
  ),
  "courier-routes": network(
    "ABCDEFG",
    [
      [23, 90],
      [88, 25],
      [88, 155],
      [157, 87],
      [193, 155],
      [276, 100],
      [224, 25],
    ],
    { AB: 6, AC: 2, BD: 4, CD: 1, CE: 3, DF: 8, DG: 2, GF: 1, EF: 4 },
  ),
  "delivery-fees": network(
    "ABCDF",
    [
      [25, 80],
      [122, 25],
      [114, 153],
      [207, 45],
      [274, 141],
    ],
    { AB: 6, AC: 1, BC: 2, BD: 3, CD: 9, CF: 11, DF: 4 },
  ),
  "site-links": network(
    "PQRST",
    [
      [27, 90],
      [112, 25],
      [108, 154],
      [217, 154],
      [270, 35],
    ],
    { PQ: 1, QR: 2, PR: 3, RS: 4, ST: 5, QT: 6, RT: 7 },
  ),
  "ridge-links": network(
    "ABCDEFG",
    Array.from({ length: 7 }, (_, i) => [24 + 42 * i, i % 2 ? 30 : 152]),
    { GF: 2, FE: 4, ED: 1, DC: 5, CB: 3, BA: 6, CE: 7, AC: 9, BD: 8, DF: 10, EG: 11 },
  ),
  "rail-pass": network(
    "ABCDEF",
    [
      [25, 54],
      [109, 25],
      [86, 144],
      [191, 65],
      [195, 155],
      [274, 112],
    ],
    { AB: 0, BC: 2, AC: 6, BD: 4, CD: 7, CE: 8, DE: 1, DF: 7, EF: 3 },
  ),
  "repair-costs": network(
    "ABCDEF",
    [
      [24, 95],
      [120, 92],
      [72, 25],
      [184, 25],
      [184, 155],
      [276, 95],
    ],
    { AC: 2, CB: 1, BD: 5, DE: 3, EF: 7, DF: 9, BE: 10 },
  ),
};
export type NetworkId = keyof typeof networks;
