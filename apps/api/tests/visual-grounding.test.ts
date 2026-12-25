import type { SlideChart, SlideDiagram } from "@paperforge/shared";
import { expect, it } from "vitest";
import { checkChart } from "../src/modules/slides/chart-grounding.js";
import { relationshipsSupported } from "../src/modules/slides/visual-grounding.js";

const passages = (text: string) => [
  {
    ordinal: 0,
    source: 1,
    sectionIndex: 0,
    section: "s",
    origin: "native" as const,
    text,
    references: [],
  },
];
const diagram = (
  structure: SlideDiagram["structure"],
  labels: string[],
  links: [number, number, string?][],
  directed?: boolean,
): SlideDiagram => ({
  kind: "diagram",
  structure,
  labels,
  links: links.map(([from, to, label]) => ({ from, to, ...(label ? { label } : {}) })),
  ...(directed === undefined ? {} : { directed }),
});
const supported = (d: SlideDiagram, t: string) => relationshipsSupported(d, passages(t), [], []);

it("draws a network link only when the source states that relation, weight and direction", () => {
  const t =
    "The road network joins four towns. A connects to B with weight 4 and to C with weight 2. An edge of weight 5 joins B and D. The edge from C to D has weight 8. Towns A and D are the terminals.";
  const n = diagram(
    "network",
    ["A", "B", "C", "D"],
    [
      [0, 1, "4"],
      [0, 2, "2"],
      [1, 3, "5"],
      [2, 3, "8"],
    ],
    false,
  );
  expect(supported(n, t)).toBe(true);
  expect(supported({ ...n, links: n.links.map((l, i) => (i ? l : { ...l, label: "5" })) }, t)).toBe(
    false,
  );
  expect(
    supported(
      diagram(
        "network",
        ["A", "B", "C", "D"],
        [
          [0, 1],
          [0, 2],
          [1, 3],
          [2, 3],
          [0, 3],
        ],
        false,
      ),
      t,
    ),
  ).toBe(false);
  expect(supported({ ...n, directed: true }, t)).toBe(false);
  expect(
    supported(
      diagram(
        "network",
        ["Client", "Gateway", "Orders", "Billing"],
        [
          [0, 1],
          [1, 2],
          [1, 3],
          [2, 3, "invoices"],
        ],
      ),
      "The client sends requests to the gateway. The gateway forwards them to orders and billing. Orders sends invoices to billing.",
    ),
  ).toBe(true);
  expect(
    supported(
      diagram(
        "network",
        ["Client", "Gateway", "Orders", "Billing"],
        [
          [1, 0],
          [1, 2],
          [1, 3],
        ],
      ),
      "The client sends requests to the gateway. The gateway forwards them to orders and billing.",
    ),
  ).toBe(false);
  expect(
    supported(
      diagram(
        "network",
        ["A", "B", "C"],
        [
          [0, 1, "4"],
          [0, 2, "2"],
        ],
        false,
      ),
      "A: B(4), C(2)",
    ),
  ).toBe(true);
  expect(
    supported(
      diagram(
        "network",
        ["A", "B", "C"],
        [
          [0, 1, "4"],
          [1, 2, "3"],
        ],
        false,
      ),
      "Edges\nA-B 4\nB-C 3",
    ),
  ).toBe(true);
  expect(
    supported(
      diagram(
        "network",
        ["A", "B", "C"],
        [
          [0, 1, "4"],
          [1, 2, "3"],
        ],
        true,
      ),
      "From | To | Weight\nA | B | 4\nB | C | 3",
    ),
  ).toBe(true);
  expect(
    supported(
      diagram(
        "network",
        ["A", "B", "C"],
        [
          [0, 1, "3"],
          [1, 2, "4"],
        ],
        true,
      ),
      "From | To | Weight\nA | B | 4\nB | C | 3",
    ),
  ).toBe(false);
  expect(
    supported(
      diagram(
        "network",
        ["A", "B", "C"],
        [
          [0, 1],
          [1, 2],
        ],
        true,
      ),
      "A does not connect to B. B connects to C.",
    ),
  ).toBe(false);
});

it("keeps every timeline event on its own date and in order", () => {
  const t =
    "Alan Turing described the Turing machine in 1936. In 1945 von Neumann set out the stored program design. ARPANET sent its first message in 1969, and the World Wide Web was proposed in 1989.";
  const l = [
    "1936: Turing machine",
    "1945: Stored program",
    "1969: ARPANET",
    "1989: World Wide Web",
  ];
  const chain: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 3],
  ];
  expect(supported(diagram("timeline", l, chain), t)).toBe(true);
  expect(
    supported(
      diagram("timeline", ["Turing machine", "Stored program", "ARPANET", "World Wide Web"], chain),
      t,
    ),
  ).toBe(true);
  expect(
    supported(
      diagram(
        "timeline",
        ["1945: Turing machine", "1936: Stored program", "1969: ARPANET", "1989: World Wide Web"],
        [
          [1, 0],
          [0, 2],
          [2, 3],
        ],
      ),
      t,
    ),
  ).toBe(false);
  expect(
    supported(
      diagram("timeline", l, [
        [1, 0],
        [0, 2],
        [2, 3],
      ]),
      t,
    ),
  ).toBe(false);
});

it("keeps each compared property on the side the source gives it", () => {
  const t =
    "Breadth-first search uses a queue, while depth-first search uses a stack. Breadth-first search finds shortest paths. Depth-first search needs less memory.";
  const g = diagram(
    "comparison",
    [
      "Breadth-first search",
      "queue",
      "shortest paths",
      "Depth-first search",
      "stack",
      "less memory",
    ],
    [
      [0, 3],
      [1, 4],
      [2, 5],
    ],
    false,
  );
  expect(supported(g, t)).toBe(true);
  expect(
    supported(
      {
        ...g,
        labels: [
          "Breadth-first search",
          "stack",
          "shortest paths",
          "Depth-first search",
          "queue",
          "less memory",
        ],
      },
      t,
    ),
  ).toBe(false);
  expect(
    supported(
      diagram(
        "comparison",
        ["Stack", "Queue", "last in first out", "first in first out"],
        [
          [0, 2],
          [1, 3],
        ],
      ),
      "A stack is last in first out. A queue is first in first out.",
    ),
  ).toBe(true);
  expect(
    supported(
      diagram(
        "comparison",
        ["Stack", "Queue", "first in first out", "last in first out"],
        [
          [0, 2],
          [1, 3],
        ],
      ),
      "A stack is last in first out. A queue is first in first out.",
    ),
  ).toBe(false);
});

const chart = (o: Partial<SlideChart>): SlideChart => ({
  kind: "chart",
  chartType: "bar",
  categories: [],
  series: [],
  ...o,
});
const problem = (c: SlideChart, t: string) => checkChart(c, passages(t), [], []).problem;

it("plots a value only against the category, series, unit and precision the source gives it", () => {
  const t =
    "Crop yield rose with nitrogen. The yield was 2.1 t/ha at 0 kg, 3.4 t/ha at 50 kg and 4.0 t/ha at 100 kg.";
  const c = chart({
    yLabel: "Yield (t/ha)",
    categories: ["0 kg", "50 kg", "100 kg"],
    series: [{ name: "Yield", values: [2.1, 3.4, 4] }],
  });
  expect(problem(c, t)).toBeUndefined();
  expect(problem(chart({ ...c, series: [{ name: "Yield", values: [2.1, 4, 3.4] }] }), t)).toBe(
    "numbers",
  );
  expect(problem(chart({ ...c, yLabel: "Yield (kg)" }), t)).toBe("numbers");
  expect(problem(chart({ ...c, yLabel: "Yield" }), t)).toBe("numbers");
  const y = "Enrolment by year\n- 2019: 120\n- 2020: about 150\n- 2021: 180";
  const e = chart({
    categories: ["2019", "2020", "2021"],
    series: [{ name: "Enrolment", values: [120, 150, 180] }],
  });
  expect(problem(e, y)).toBe("numbers");
  expect(
    problem(chart({ ...e, series: [{ ...e.series[0]!, approximate: true }] }), y),
  ).toBeUndefined();
  expect(
    problem(
      chart({
        ...e,
        categories: ["2019", "2020", "2021", "2022"],
        series: [{ name: "Enrolment", values: [120, 150, 180, 210], approximate: true }],
      }),
      y,
    ),
  ).toBe("numbers");
  const m =
    "At 1,000 items merge sort took 1.2 ms and insertion sort took 3.1 ms. At 2,000 items merge sort took 2.6 ms and insertion sort took 12.4 ms.";
  const s = chart({
    yLabel: "Time (ms)",
    xLabel: "items",
    categories: ["1,000", "2,000"],
    series: [
      { name: "Merge sort", values: [1.2, 2.6] },
      { name: "Insertion sort", values: [3.1, 12.4] },
    ],
  });
  expect(problem(s, m + " Time")).toBeUndefined();
  expect(
    problem(
      chart({
        ...s,
        series: [
          { name: "Merge sort", values: [3.1, 2.6] },
          { name: "Insertion sort", values: [1.2, 12.4] },
        ],
      }),
      m + " Time",
    ),
  ).toBe("numbers");
  const g =
    "Items | Merge sort (ms) | Insertion sort (ms)\n1,000 | 1.2 | 3.1\n2,000 | 2.6 | 12.4\nTime";
  expect(problem(s, g)).toBeUndefined();
  expect(
    problem(
      s,
      "Running time in ms\nItems Merge sort Insertion sort\n1,000 1.2 3.1\n2,000 2.6 12.4",
    ),
  ).toBeUndefined();
  expect(
    problem(chart({ ...e }), "Costs\n- 2019: 120\n- 2020: 150\n- 2021: 180\nEnrolment grew."),
  ).toBe("numbers");
});

it("tells a row label from a value that happens to equal another label", () => {
  const text = "Day | Shade (mm) | Full sun (mm)\n3 | 4 | 6\n6 | 9 | 15\n9 | 14 | 27";
  const heights = chart({
    xLabel: "Day",
    yLabel: "mm",
    categories: ["3", "6", "9"],
    series: [
      { name: "Shade", values: [4, 9, 14] },
      { name: "Full sun", values: [6, 15, 27] },
    ],
  });
  expect(problem(heights, text)).toBeUndefined();
  const swapped = [
    { name: "Shade", values: [6, 9, 14] },
    { name: "Full sun", values: [4, 15, 27] },
  ];
  expect(problem({ ...heights, series: swapped }, text)).toBe("numbers");
  const across = "Bed | 2019 | 2020\nShade (mm) | 4 | 9\nFull sun (mm) | 6 | 15";
  const years = {
    ...heights,
    categories: ["2019", "2020"],
    series: [
      { name: "Shade", values: [4, 9] },
      { name: "Full sun", values: [6, 15] },
    ],
  };
  expect(problem({ ...years, xLabel: undefined }, across)).toBeUndefined();
  // The unit beside the row name cannot be left out.
  expect(problem({ ...years, xLabel: undefined, yLabel: undefined }, across)).toBe("numbers");
});
