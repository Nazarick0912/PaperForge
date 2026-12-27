import type { SlideChart, SlideDiagram } from "@paperforge/shared";
import { expect, it } from "vitest";
import { checkChart, mentions, textGrids } from "../src/modules/slides/chart-grounding.js";
import { linksSupported } from "../src/modules/slides/diagram-grounding.js";
import {
  draftVisual,
  inspectVisual,
  settleVisual,
} from "../src/modules/slides/generated-visual.js";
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
const inspected = (visual: SlideDiagram | SlideChart, text: string) =>
  inspectVisual(
    {
      id: crypto.randomUUID(),
      title: "Results",
      layout: "titleAndContent",
      body: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Compare" }] }] },
      sourceReferences: [],
    },
    { kind: visual.kind, description: "Compare results" },
    visual,
    passages(text),
    "academic-clean",
  );

it("keeps the grid caption above the header across a separator", () => {
  const header = "Group | Time\n";
  for (const separator of ["", "--- | ---\n"]) {
    const grid = header + separator + "A | 7";
    expect(textGrids(grid)[0]?.caption).toBe("");
    expect(textGrids("Latency in ms\n" + grid)[0]?.caption).toBe("Latency in ms");
  }
});

it("matches and reserves a whole numeric label including its unit", () => {
  expect(mentions("10 mss", ["10 ms"])).toEqual([]);
  expect(mentions("10  ms.", ["10 ms", "ms"])).toEqual([{ start: 0, end: 6, index: 0 }]);
});

it("orders events on the same date by their names in the source", () => {
  const source = "Alpha in 2024 followed by Beta in 2024.";
  const check = (labels: string[]) =>
    linksSupported(diagram("timeline", labels, [[0, 1]]), source, [], () => false);
  expect(check(["2024: Alpha", "2024: Beta"])).toBe(true);
  expect(check(["2024: Beta", "2024: Alpha"])).toBe(false);
});

it.each([
  ["On 1 June 2024, Landing happened after Launch.", "1 June 2024", true],
  ["On 1 June 2024, Landing, three hours after the Launch.", "1 June 2024", true],
  ["In 2024, Landing followed Launch.", "2024", true],
  ["In 2024, Landing follows Launch.", "2024", true],
  ["In 2024, Landing happened following Launch.", "2024", true],
  ["In 2024, Landing was preceded by Launch.", "2024", true],
  ["On 1 June 2024, before the Landing, Launch happened.", "1 June 2024", true],
  ["Landing on 1 June 2024 came after Launch on 1 June 2024.", "1 June 2024", true],
  ["In 2024, Launch followed by Landing.", "2024", true],
  ["In 2024, Launch before Landing.", "2024", true],
  ["In 2024, Launch preceded Landing.", "2024", true],
  ["In 2024, after Launch, Landing happened.", "2024", true],
  ["On 1 June 2024, Launch, Landing.", "1 June 2024", true],
  ["In 2024, Landing happened. In 2024, Launch occurred before Landing.", "2024", false],
])("orders equal dates in %j", (source, date, launchFirst) => {
  const labels = [`${date}: Launch`, `${date}: Landing`];
  expect.soft(!!inspected(diagram("timeline", labels, [[0, 1]]), source).visual).toBe(launchFirst);
  expect(!!inspected(diagram("timeline", [...labels].reverse(), [[0, 1]]), source).visual).toBe(
    !launchFirst,
  );
});

it.each<[string, string?, string?]>([
  [
    "On 1 June 2024, Launch took place at 09:00, and recovery began immediately after Landing at 11:00.",
  ],
  ["On 1 June 2024, Launch took place at 09:00 but recovery began after Landing."],
  ["On 1 June 2024, Launch took place while recovery began following Landing."],
  ["On 1 June 2024, Launch ended and recovery followed Landing."],
  ["On 1 June 2024, Launch ends and recovery follows Landing."],
  ["On 1 June 2024, Launch ended and recovery was preceded by Landing."],
  ["On 1 June 2024, Launch ended and this recovery began after Landing."],
  ["On 1 June 2024, Launch ended and recovery will be held after Landing."],
  ["On 1 June 2024, Launch ended and May exams began after Landing."],
  ["On 1 June 2024, Launch ended and Will left after Landing."],
  ["On 1 June 2024, Launch ended and this recovery will be held after Landing."],
  ["On 1 June 2024, Landing was delayed and began after Launch."],
  ["On 1 June 2024, Landing was delayed and then followed Launch."],
  ["On 1 June 2024, Landing was delayed and will be completed after Launch."],
  ["On 1 June 2024, Landing was delayed and would be held after Launch."],
  ["On 1 June 2024, Landing was delayed and could have been held after Launch."],
  ["On 1 June 2024, Landing was delayed and will now be held after Launch."],
  ["On 1 June 2024, Landing was delayed and did start after Launch."],
  ["On 1 June 2024, Landing was delayed and will start after Launch."],
  ["On 1 June 2024, Landing was delayed and will proceed after Launch."],
  ["On 1 June 2024, Landing was delayed and it will be held after Launch."],
  ["On 1 June 2024, Landing was delayed and it'll be held after Launch."],
  ["On 1 June 2024, Landing was delayed and will be preceded by Launch."],
  ["On 1 June 2024, Landings were delayed and have been held after Launch.", "Launch", "Landings"],
  [
    "The workshop has been rescheduled and will be held after lunch on 1 June 2024",
    "lunch",
    "workshop",
  ],
  ["On 1 June 2024, Landing was delayed and it began after Launch."],
  ["On 1 June 2024, Landing was delayed, but this happened after Launch."],
  ["On 1 June 2024, Landing was delayed and that happened after Launch."],
  ["On 1 June 2024, Landings were delayed and they began after Launch.", "Launch", "Landings"],
  ["On 1 June 2024, Landings were delayed and these began after Launch.", "Launch", "Landings"],
  ["On 1 June 2024, Both landings were delayed and both began after Launch.", "Launch", "Landings"],
  ["On 1 June 2024, Landing and recovery began after Launch."],
  ["On 1 June 2024, Landing, which came after Launch, was delayed."],
  ["On 1 June 2024, Landing, three hours after the Launch."],
  ["Landing on June 1, 2024 followed Launch."],
  [
    "Before lunch, students registered and attended orientation on 1 June 2024.",
    "orientation",
    "lunch",
  ],
  [
    "Before lunch, students registered and staff ran orientation on 1 June 2024.",
    "orientation",
    "lunch",
  ],
  [
    "On 1 June 2024, Workshop met at 09:00, and recovery began after Landing at 11:00.",
    "Workshop",
    "Landing",
  ],
])(
  "checks which event the time marker describes in %j",
  (source, first = "Launch", second = "Landing") => {
    const labels = [`June 1, 2024: ${first}`, `June 1, 2024: ${second}`];
    expect.soft(supported(diagram("timeline", labels, [[0, 1]]), source)).toBe(true);
    expect(supported(diagram("timeline", [...labels].reverse(), [[0, 1]]), source)).toBe(false);
  },
);

it.each([
  ["2024: Workshop", "2024: Conference", true],
  ["2024: Conference", "2024: Workshop", false],
])("orders the dated occurrence from %s to %s", (from, to, accepted) => {
  const source = "2023: Conference, then 2024: Workshop, then 2024: Conference.";
  expect(!!inspected(diagram("timeline", [from, to], [[0, 1]]), source).visual).toBe(accepted);
});

it("reads the direction of left and right arrows", () => {
  const link = diagram("network", ["Alpha", "Beta"], [[0, 1]], true);
  for (const [right, left] of [
    ["→", "←"],
    ["⇒", "⇐"],
    ["->", "<-"],
    ["=>", "<="],
  ]) {
    expect(supported(link, "Alpha " + right + " Beta")).toBe(true);
    expect(supported(link, "Beta " + left + " Alpha")).toBe(true);
    expect(supported(link, "Alpha " + left + " Beta")).toBe(false);
  }
});

it.each([
  ["→", false],
  ["⇒", false],
  ["⟶", false],
  ["->", false],
  ["=>", false],
  ["←", true],
  ["⇐", true],
  ["<-", true],
  ["<=", true],
])("keeps each link in a numbered chain written with %s", (arrow, leftward) => {
  for (const nodes of [
    ["1", "2", "3"],
    ["1", "2", "3", "4"],
    ["Router 1", "2", "Router 3"],
    ["Router 1", "Router 2", "Router 3"],
  ]) {
    const source = `The only links are ${nodes.join(` ${arrow} `)}.`;
    const labels = leftward ? [...nodes].reverse() : nodes;
    const adjacent = labels.slice(1).map((_, i): [number, number] => [i, i + 1]);
    expect.soft(supported(diagram("network", labels, adjacent, true), source), source).toBe(true);
    for (const weight of [undefined, "2"]) {
      const shortcut = diagram("network", [labels[0]!, labels.at(-1)!], [[0, 1, weight]], true);
      expect.soft(supported(shortcut, source), source).toBe(false);
    }
  }
});

it.each([
  ["Alpha → 12 → Beta", ["Alpha", "Beta"], "12", true],
  ["Alpha --12--> Beta", ["Alpha", "Beta"], "-12", true],
  ["Alpha <--12--> Beta", ["Beta", "Alpha"], "-12", false],
  ["1 --12--> 3", ["1", "3"], "-12", true],
  ["1 <--12--> 3", ["3", "1"], "-12", false],
])("keeps the link and weight in %j", (source, labels, weight, directed) => {
  expect(supported(diagram("network", labels, [[0, 1]], directed), source)).toBe(true);
  expect(supported(diagram("network", labels, [[0, 1, weight]], directed), source)).toBe(true);
});

it.each([
  ["R1", "12", "R2", true],
  ["S1", "2", "v3", true],
  ["R1", "2", "Router 3", true],
  ["Router 1", "12", "Router 2", true],
  ["S", "10", "1", true],
  ["1", "8", "T", true],
  ["Source", "10", "1", true],
  ["R1", "12", "1", true],
  ["1", "2", "3", false],
  ["Router 1", "2", "Router 3", false],
  ["Router 1", "2", "3", false],
  ["1", "12", "3", false],
])("distinguishes a weight from a node in %s → %s → %s", (from, middle, to, direct) => {
  const labels = [from, to];
  for (const source of [`${from} -> ${middle} -> ${to}`, `${to} ← ${middle} ← ${from}`]) {
    const check = (a: number, b: number, weight?: string) =>
      supported(diagram("network", labels, [[a, b, weight]], true), source + ". Other cost: 9.");
    expect.soft(check(0, 1), source).toBe(direct);
    expect.soft(check(0, 1, middle), source).toBe(direct);
    expect.soft(check(0, 1, "9"), source).toBe(false);
    expect.soft(check(1, 0), source).toBe(false);
    expect.soft(check(1, 0, middle), source).toBe(false);
    if (!direct) {
      const nodes = [from, middle, to];
      const adjacent = (a: number, b: number) =>
        supported(diagram("network", nodes, [[a, b]], true), source);
      expect.soft(adjacent(0, 1), source).toBe(true);
      expect.soft(adjacent(1, 2), source).toBe(true);
      expect.soft(adjacent(1, 0), source).toBe(false);
      expect.soft(adjacent(2, 1), source).toBe(false);
    }
  }
});

it("keeps capacities on links to and from a numbered node", () => {
  const source = "Edge capacities are written between arrows. S → 10 → 1. 1 → 8 → T.";
  const check = (inbound?: string, outbound?: string) => {
    const links: Parameters<typeof diagram>[2] = [
      [0, 1, inbound],
      [1, 2, outbound],
    ];
    return supported(diagram("network", ["S", "1", "T"], links, true), source);
  };
  expect.soft(check()).toBe(true);
  expect.soft(check("10", "8")).toBe(true);
  expect(check("8", "10")).toBe(false);
});

it("checks a link weight against the unit in its own clause", () => {
  const check = (label: string, source = "Alpha → Beta at 5 ms. An unrelated mass of 5 kg.") =>
    linksSupported(
      diagram("network", ["Alpha", "Beta"], [[0, 1, label]], true),
      source,
      [],
      () => false,
    );
  expect(check("5 ms")).toBe(true);
  expect(check("5 milliseconds")).toBe(true);
  expect(check("5", "Alpha → Beta at 5.")).toBe(true);
  expect(check("5 kg")).toBe(false);
  expect(check("6 kg")).toBe(false);
});

it.each([
  ["Alpha → Beta at 5  ms.", "5 ms", true],
  ["Alpha → Beta at 5\u00a0ms.", "5 ms", true],
  ["Alpha → Beta at 5  ms.", "5 kg", false],
  ["Alpha → Beta at 5\u00a0ms.", "5 kg", false],
  ["Alpha → Beta at 5 µs.", "5 μs", true],
  ["Alpha → Beta at 5 μs.", "5 µs", true],
  ["Alpha → Beta at 5 μs.", "5 ms", false],
  ["From | To | Latency (ms)\n--- | --- | ---\nAlpha | Beta | 5", "5 ms", true],
  ["From | To | Latency (ms)\n--- | --- | ---\nAlpha | Beta | 5", "5 kg", false],
  ["Latency in ms\nFrom | To | Latency\n--- | --- | ---\nAlpha | Beta | 5", "5 ms", true],
  ["Latency in ms\nFrom | To | Latency\n--- | --- | ---\nAlpha | Beta | 5", "5 kg", false],
  ["Alpha → Beta at 5 ms.", "5 (kg)", false],
  ["Alpha → Beta at 5 ms.", "5 [kg]", false],
  ["Alpha → Beta at 5 ms.", "5 (ms)", true],
  ["Alpha → Beta at 5 ms.", "5 [ms]", true],
  ["Alpha → Beta at 5 ms.", "5 ( ms )", true],
  ["Alpha → Beta at 5 (ms).", "5 ms", true],
  ["Alpha → Beta at 5 [ms].", "5 kg", false],
  ["Alpha → Beta at 5 with low jitter.", "5 ms", true],
  ["Alpha → Beta at 5 ms.", "5 with", true],
  ["Alpha → Beta at 5 milliseconds.", "5 ms", true],
  ["Alpha → Beta at ms 5.", "ms 5", true],
  ["Alpha → Beta at ms 5.", "5 kg", false],
  ["Alpha → Beta at 5 ms.", "6 ms", false],
])("checks the link weight in %j against %j", (source, label, accepted) => {
  const d = diagram("network", ["Alpha", "Beta"], [[0, 1, label]], true);
  const text = source + "\nAn unrelated sample weighed 5 kg with readings of 5 ms and 6 ms.";
  expect(!!inspected(d, text).visual).toBe(accepted);
});

it.each([
  ["μs", "12 µs", true],
  ["μs", "12 kg", false],
  ["μs", "12 [kg]", false],
  ["µs", "12 µs", true],
  ["µs", "12 kg", false],
  ["µs", "12 [kg]", false],
  ["Milliseconds", "12 ms", true],
  ["Milliseconds", "12 kg", false],
  ["Milliseconds", "12 [kg]", false],
])("uses the unit-only heading %s to check %s", (heading, label, accepted) => {
  const source = `Start | End | ${heading}\nOak | Elm | 12\nAn unrelated sample weighed 12 kg.`;
  const d = diagram("network", ["Oak", "Elm"], [[0, 1, label]], true);
  expect(linksSupported(d, source, [], () => false)).toBe(accepted);
  expect(!!inspected(d, source + "\nThe worksheet abbreviates milliseconds as ms.").visual).toBe(
    accepted,
  );
});

it.each([
  ["12 µs", true],
  ["12 ms", false],
])("uses the column's unit over the caption's when checking %s", (label, accepted) => {
  const source =
    "Durations in ms\nStart | End | μs\nOak | Elm | 12\nAn unrelated sample weighed 12 kg.";
  const d = diagram("network", ["Oak", "Elm"], [[0, 1, label]], true);
  expect(!!inspected(d, source).visual).toBe(accepted);
});

it.each([
  ["A to B", ["A", "B"], true, "Node | A | B\nA | 0 | 12\nB | 0 | 0", "12 ms", true],
  ["A to W", ["A", "W"], true, "Node | A | W\nA | 0 | 12\nW | 0 | 0", "12 ms", true],
  ["A to N", ["A", "N"], true, "Node | A | N\nA | 0 | 12\nN | 0 | 0", "12 ms", true],
  ["B to A, mirrored", ["B", "A"], false, "Node | B | A\nB | 0 | 0\nA | 12 | 0", "12 ms", true],
  ["A to C", ["A", "C"], true, "Node | A | C\nA | 0 | 12\nC | 0 | 0", "12 km", false],
])("uses the matrix caption for %s", (_link, labels, directed, matrix, label, accepted) => {
  const source = `Latency in ms\n${matrix}`;
  const d = diagram("network", labels, [[0, 1, label]], directed);
  expect(linksSupported(d, source, [], () => false)).toBe(accepted);
  expect(!!inspected(d, source).visual).toBe(accepted);
});

it.each([
  ["12 ms.", true],
  ["12 kg.", false],
  ["12 (kg).", false],
  ["12 [kg].", false],
])("checks the unit before the punctuation in %s", (label, accepted) => {
  const source = "Oak → Elm at 12 ms. A sample weighed 12 kg.";
  const d = diagram("network", ["Oak", "Elm"], [[0, 1, label]], true);
  expect(!!inspected(d, source).visual).toBe(accepted);
});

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

it("plots response counts with a spaced slash in the caption", () => {
  const source = "Responses (yes / no)\nSite | Yes | No\nOak | 12 | 8\nElm | 14 | 6";
  const c = chart({
    categories: ["Oak", "Elm"],
    series: [
      { name: "Yes", values: [12, 14] },
      { name: "No", values: [8, 6] },
    ],
  });
  expect(inspected(c, source).visual).toEqual(c);
});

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

type DiagramCase = [
  accepted: boolean,
  structure: SlideDiagram["structure"],
  labels: string[],
  links: [number, number, string?][],
  directed: boolean | undefined,
  source: string,
];
const diagramCases: DiagramCase[] = [
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Alpha connects to Gamma and Gamma connects to Beta.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    false,
    "Alpha connects to Gamma and Gamma connects to Beta.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta", "Gamma"],
    [
      [0, 1],
      [0, 2],
    ],
    undefined,
    "Alpha connects to Gamma and Gamma connects to Beta.",
  ],
  [
    true,
    "network",
    ["Alpha", "Beta", "Gamma"],
    [
      [0, 2],
      [2, 1],
    ],
    undefined,
    "Alpha connects to Gamma and Gamma connects to Beta.",
  ],
  [
    false,
    "network",
    ["Alpha", "Gamma"],
    [[0, 1, "4"]],
    undefined,
    "Alpha connects to Beta with weight 4 and to Gamma with weight 2.",
  ],
  [
    true,
    "network",
    ["Alpha", "Gamma"],
    [[0, 1, "2"]],
    undefined,
    "Alpha connects to Beta with weight 4 and to Gamma with weight 2.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta", "Gamma"],
    [
      [0, 1, "4"],
      [0, 2, "4"],
    ],
    undefined,
    "Alpha connects to Beta with weight 4 and to Gamma with weight 2.",
  ],
  [
    false,
    "network",
    ["Alpha", "Gamma"],
    [[0, 1, "weight 4"]],
    undefined,
    "Alpha connects to Beta with weight 4 and to Gamma with weight 2.",
  ],
  [
    true,
    "network",
    ["Alpha", "Beta", "Gamma"],
    [
      [0, 1, "4"],
      [0, 2, "2"],
    ],
    undefined,
    "Alpha connects to Beta with weight 4 and to Gamma with weight 2.",
  ],
  [
    true,
    "network",
    ["Alpha", "Beta"],
    [[0, 1, "4"]],
    undefined,
    "Alpha connects to Beta with weight 4 and to Gamma with weight 2.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1, "2"]],
    undefined,
    "Alpha connects to Beta with weight 4 and to Gamma with weight 2.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1, "2"]],
    undefined,
    "Alpha connects to Beta and to Gamma with weight 2.",
  ],
  [
    false,
    "network",
    ["Alpha", "Gamma", "Beta", "Delta"],
    [
      [0, 1],
      [0, 2],
      [2, 3],
    ],
    undefined,
    "Alpha connects to Gamma and Beta connects to Delta.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Gamma connects to Alpha and connects to Beta.",
  ],
  [false, "network", ["Alpha", "Beta"], [[0, 1]], false, "Gamma connects to Alpha and Beta."],
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Alpha connects to Gamma, which connects to Beta.",
  ],
  [
    true,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Alpha, which connects to Beta, is large.",
  ],
  [true, "network", ["Alpha", "Beta"], [[0, 1]], undefined, "Alpha connects to Gamma and Beta."],
  [
    true,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Alpha is connected by an edge of weight 4 to Beta.",
  ],
  [
    true,
    "network",
    ["Alpha", "Beta"],
    [[0, 1, "4"]],
    undefined,
    "Alpha is connected by an edge of weight 4 to Beta.",
  ],
  [false, "network", ["Alpha", "Beta"], [[0, 1]], undefined, "Alpha connects Gamma to Beta."],
  [false, "network", ["Alpha", "Beta"], [[0, 1]], undefined, "Alpha → Gamma → Beta"],
  [true, "network", ["Alpha", "Beta"], [[0, 1]], undefined, "Alpha → Beta"],
  [true, "network", ["Alpha", "Beta"], [[0, 1, "invoices"]], undefined, "Alpha --invoices--> Beta"],
  [true, "network", ["Beta", "Alpha"], [[0, 1]], undefined, "Alpha is fed by Beta."],
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Alpha feeds Gamma and Gamma feeds Beta.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Alpha connects to Gamma through Beta.",
  ],
  [
    false,
    "network",
    ["orders", "shipping", "billing"],
    [
      [0, 2, "receipts"],
      [0, 1, "invoices"],
    ],
    undefined,
    "Orders sends invoices to billing and receipts to shipping.",
  ],
  [
    true,
    "network",
    ["gateway", "orders", "billing"],
    [
      [0, 1, "requests"],
      [0, 2, "requests"],
    ],
    undefined,
    "The gateway forwards requests to orders and billing.",
  ],
  [
    false,
    "network",
    ["Beta", "Alpha"],
    [[0, 1]],
    undefined,
    "The edge from Alpha to Gamma and from Gamma to Beta.",
  ],
  [
    false,
    "network",
    ["Alpha", "Beta", "Gamma"],
    [
      [1, 0],
      [0, 2],
    ],
    undefined,
    "An edge goes from Alpha to Gamma and from Gamma to Beta.",
  ],
  [
    true,
    "network",
    ["Alpha", "Beta"],
    [[0, 1]],
    undefined,
    "Alpha connects directly to the main gateway Beta.",
  ],
  [
    true,
    "network",
    ["Alpha", "Beta", "Gamma"],
    [
      [0, 1, "4"],
      [0, 2, "2"],
    ],
    undefined,
    "Alpha connects to Beta and Gamma with weights 4 and 2.",
  ],
  [
    false,
    "network",
    ["Alpha", "Gamma"],
    [[0, 1, "4"]],
    undefined,
    "Alpha connects to Beta and Gamma with weights 4 and 2.",
  ],
  ...(["process", "hierarchy", "timeline", "network"] as const).flatMap((k): DiagramCase[] =>
    [
      "Alpha does not connect to Beta.",
      "Alpha never leads to Beta.",
      "There is no link between Alpha and Beta.",
      "Alpha cannot send data to Beta.",
      "Alpha doesn't connect to Beta.",
      "There is no direct connection from Alpha to Beta.",
      "Alpha and Beta are not connected.",
      "The edge from Alpha to Beta does not exist.",
      "Alpha does not connect to Gamma or Beta.",
      "Alpha connects to Gamma but not to Beta.",
      "Do not connect Alpha to Beta.",
      "Alpha has no edge to Beta.",
      "No edge joins Alpha and Beta.",
      "Alpha is not linked to Beta.",
    ].map((t): DiagramCase => [false, k, ["Alpha", "Beta"], [[0, 1]], undefined, t]),
  ),
  ...[
    "Alpha is not final, so Beta follows.",
    "Alpha does not use heat, then Beta starts.",
    "Alpha is never complete without Beta.",
    "Do not run Alpha twice, then Beta.",
    "Alpha then Beta. This is not a cycle.",
  ].map((t): DiagramCase => [true, "process", ["Alpha", "Beta"], [[0, 1]], undefined, t]),
  [
    true,
    "timeline",
    ["January 2001: Launch", "June 2001: Landing"],
    [[0, 1]],
    undefined,
    "January 2001: Launch. June 2001: Landing.",
  ],
  [
    false,
    "timeline",
    ["June 2001: Launch", "June 2001: Landing"],
    [[0, 1]],
    undefined,
    "January 2001: Launch. June 2001: Landing.",
  ],
  [
    false,
    "timeline",
    ["January 2001: Landing", "June 2001: Launch"],
    [[0, 1]],
    undefined,
    "January 2001: Launch. June 2001: Landing.",
  ],
  [
    false,
    "timeline",
    ["January 2001: Landing", "June 2001: Launch"],
    [[0, 1]],
    undefined,
    "Launch in January 2001, landing in June 2001.",
  ],
  [
    true,
    "timeline",
    ["January 2001: Launch", "June 2001: Landing"],
    [[0, 1]],
    undefined,
    "Launch in January 2001, landing in June 2001.",
  ],
  [
    false,
    "timeline",
    ["Landing", "Launch"],
    [[0, 1]],
    undefined,
    "Launch in January 2001, landing in June 2001.",
  ],
  [
    true,
    "timeline",
    ["2001: Launch", "2001: Landing"],
    [[0, 1]],
    undefined,
    "January 2001: Launch. June 2001: Landing.",
  ],
  [
    false,
    "timeline",
    ["2001: Landing", "2001: Launch"],
    [[0, 1]],
    undefined,
    "January 2001: Launch. June 2001: Landing.",
  ],
  [
    false,
    "timeline",
    ["Q1 2024: Launch", "Q2 2024: Landing"],
    [[0, 1]],
    undefined,
    "Q2 2024: Launch. Q3 2024: Landing.",
  ],
  [
    true,
    "timeline",
    ["Q1 2024: Launch", "Q3 2024: Landing"],
    [[0, 1]],
    undefined,
    "Q1 2024: Launch. Q3 2024: Landing.",
  ],
  [
    false,
    "timeline",
    ["2001-06: Launch", "2002: Landing"],
    [[0, 1]],
    undefined,
    "2001-01: Launch. 2002: Landing.",
  ],
  [
    true,
    "timeline",
    ["January 2001: Launch", "2002: Landing"],
    [[0, 1]],
    undefined,
    "Launch: January 2001. 2002: Landing.",
  ],
  [
    false,
    "timeline",
    ["15 June 2001: Launch", "2002: Landing"],
    [[0, 1]],
    undefined,
    "Launch: 14 June 2001. 2002: Landing.",
  ],
  [
    true,
    "timeline",
    ["15 June 2001: Launch", "2002: Landing"],
    [[0, 1]],
    undefined,
    "Launch: 15 June 2001. 2002: Landing.",
  ],
  [
    true,
    "timeline",
    ["Jan 2001: Launch", "2002: Landing"],
    [[0, 1]],
    undefined,
    "In Jan. 2001 the Launch took place. In 2002, the landing followed.",
  ],
  [
    false,
    "timeline",
    ["1936: Neumann", "1945: Turing"],
    [[0, 1]],
    undefined,
    "Turing 1936 and Neumann 1945.",
  ],
  [
    false,
    "comparison",
    ["BFS", "queue", "DFS", "stack"],
    [
      [0, 3],
      [1, 2],
    ],
    false,
    "BFS uses a queue. DFS uses a stack.",
  ],
  [
    false,
    "comparison",
    ["BFS", "queue", "DFS", "stack"],
    [
      [0, 3],
      [2, 1],
    ],
    undefined,
    "BFS uses a queue, DFS uses a stack.",
  ],
  [
    true,
    "comparison",
    ["BFS", "queue", "DFS", "stack"],
    [
      [0, 2],
      [1, 3],
    ],
    false,
    "BFS uses a queue. DFS uses a stack.",
  ],
  [
    false,
    "comparison",
    ["BFS", "DFS", "stack", "queue"],
    [
      [0, 2],
      [1, 3],
    ],
    false,
    "BFS uses a queue. DFS uses a stack.",
  ],
  [
    true,
    "comparison",
    ["BFS", "DFS", "queue", "stack"],
    [
      [0, 2],
      [1, 3],
    ],
    false,
    "BFS uses a queue. DFS uses a stack.",
  ],
  [
    false,
    "comparison",
    ["BFS", "stack", "DFS", "queue"],
    [
      [0, 2],
      [1, 3],
    ],
    false,
    "BFS uses a queue. DFS uses a stack.",
  ],
  [
    false,
    "comparison",
    ["TCP", "UDP", "reliable", "fast"],
    [
      [0, 2],
      [1, 3],
    ],
    false,
    "TCP is not reliable. UDP is fast.",
  ],
  [
    false,
    "comparison",
    ["TCP", "handshake", "UDP", "fast"],
    [
      [0, 2],
      [1, 3],
    ],
    false,
    "TCP does not use a handshake. UDP is fast.",
  ],
];

it("reads every link, date and pairing from the clause that states it", () => {
  const wrong = diagramCases.filter(
    ([accepted, structure, labels, links, directed, source]) =>
      supported(diagram(structure, labels, links, directed), source) !== accepted,
  );
  expect(wrong).toEqual([]);
});

const years = ["2022", "2023"];
const plot = (categories: string[], series: Record<string, number[]>, labels = {}) =>
  chart({
    categories,
    series: Object.entries(series).map(([name, values]) => ({ name, values })),
    ...labels,
  });
const measured = "Sample | Mass (kg) | Time (ms)\nA1 | 10 | 20\nB1 | 30 | 40";
const flattened = "Sample Mass (kg) Time (ms)\nA1 10 20\nB1 30 40";
const mixed = { Mass: [10, 30], Time: [20, 40] };
const regions = "East sales 10. East costs 30. West sales 20. West costs 40.";
const partial = "In 2022 and 2023, retail revenue 10 and 20; wholesale revenue is unavailable.";
const chartCases: [boolean, SlideChart, string][] = [
  ...[measured, flattened].flatMap((t): [boolean, SlideChart, string][] => [
    [false, plot(["A1", "B1"], mixed, { yLabel: "Time (ms)" }), t],
    [false, plot(["A1", "B1"], mixed, { yLabel: "Mass (kg)" }), t],
    [false, plot(["A1", "B1"], mixed), t],
    [false, plot(["A1", "B1"], { "Mass (kg)": [10, 30], "Time (ms)": [20, 40] }), t],
    [
      false,
      plot(["A1", "B1"], { "Mass (kg)": [10, 30], "Time (ms)": [20, 40] }, { yLabel: "Time (ms)" }),
      t,
    ],
    [false, plot(["A1", "B1"], { Mass: [10, 30] }, { yLabel: "Time (ms)" }), t],
    [false, plot(["A1", "B1"], { Mass: [10, 30] }, { yLabel: "Mass (ms)" }), t],
  ]),
  [true, plot(["A1", "B1"], { Mass: [10, 30] }, { yLabel: "Mass (kg)" }), measured],
  [true, plot(["A1", "B1"], { Time: [20, 40] }, { yLabel: "Time (ms)" }), measured],
  [
    false,
    plot(["A1", "B1"], { Mass: [10, 30] }, { yLabel: "Mass (ms)" }),
    "Mass (kg)\n- A1 10\n- B1 30\nTime in ms",
  ],
  [
    true,
    plot(["A1", "B1"], { Mass: [10, 30] }, { yLabel: "Mass (kg)" }),
    "Mass (kg)\n- A1 10\n- B1 30\nTime in ms",
  ],
  [
    false,
    plot(["A1", "B1"], { Wait: [10, 30] }, { yLabel: "Wait (minutes)" }),
    "Sample | Wait (hours)\nA1 | 10\nB1 | 30\nminutes",
  ],
  [
    true,
    plot(["A1", "B1"], { Wait: [10, 30] }, { yLabel: "Wait (hours)" }),
    "Sample | Wait (hours)\nA1 | 10\nB1 | 30\nminutes",
  ],
  [
    true,
    plot(["A1", "B1"], { "Dose 5 mg": [1, 2], "Dose 9 mg": [3, 4] }, { yLabel: "Yield (g)" }),
    "Yield in g\nPlot | Dose 5 mg | Dose 9 mg\nA1 | 1 g | 3 g\nB1 | 2 g | 4 g",
  ],
  [
    true,
    plot(["A1", "B1"], { "Dose 5 mg": [1, 2], "Dose 3 g": [3, 4] }),
    "Plot | Dose 5 mg | Dose 3 g\nA1 | 1 | 3\nB1 | 2 | 4",
  ],
  // Two units never share one axis, whether the chart, a heading or a sentence spells them out.
  ...[
    ["Wait (hours)", "Travel (minutes)"],
    ["Wait", "Travel"],
  ].map(([wait, travel]): [boolean, SlideChart, string] => [
    false,
    plot(["A1", "B1"], { [wait!]: [10, 30], [travel!]: [20, 40] }),
    "Sample | Wait (hours) | Travel (minutes)\nA1 | 10 | 20\nB1 | 30 | 40",
  ]),
  [
    false,
    plot(["A1", "B1"], { Wait: [10, 30], Travel: [20, 40] }),
    "A1 wait 10 hours. A1 travel 20 minutes. B1 wait 30 hours. B1 travel 40 minutes.",
  ],
  [
    false,
    plot(["A1", "B1"], { "Seed (grams)": [10, 30], "Husk (milligrams)": [20, 40] }),
    "Sample | Seed (grams) | Husk (milligrams)\nA1 | 10 | 20\nB1 | 30 | 40",
  ],
  [
    true,
    plot(["A1", "B1"], { Wait: [10, 30], Travel: [20, 40] }, { yLabel: "Wait (minutes)" }),
    "Sample | Wait (minutes) | Travel (min)\nA1 | 10 | 20\nB1 | 30 | 40",
  ],
  [false, plot(["A1", "B1"], { Wait: [] }), measured],
  [false, plot([], { Mass: [] }), measured],
  [false, plot(["A1", "B1"], {}), measured],
  [false, plot(years, { "Wholesale revenue": [10, 20] }), partial],
  [true, plot(years, { "Retail revenue": [10, 20] }), partial],
  [false, plot(years, { "Retail revenue": [10, 20], "Wholesale revenue": [10, 20] }), partial],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "Retail revenue was 10 in 2022 and 20 in 2023, and wholesale revenue is unavailable.",
  ],
  [
    true,
    plot(years, { "Retail revenue": [10, 20] }),
    "Retail revenue was 10 in 2022 and 20 in 2023, and wholesale revenue is unavailable.",
  ],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "Wholesale revenue is unavailable. Retail revenue was 10 in 2022 and 20 in 2023.",
  ],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "Wholesale revenue fell. Retail revenue was 10 in 2022 and 20 in 2023.",
  ],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "Retail revenue was 10 in 2022 and 20 in 2023, unlike wholesale revenue.",
  ],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "Unlike wholesale revenue, retail revenue was 10 in 2022 and 20 in 2023.",
  ],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "There is no data for wholesale revenue.\nRetail revenue\n2022: 10\n2023: 20",
  ],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "Wholesale revenue is not available\n2022: 10\n2023: 20",
  ],
  [
    false,
    plot(years, { "Wholesale revenue": [10, 20] }),
    "Wholesale revenue is unavailable.\nRetail revenue\n2022: 10\n2023: 20",
  ],
  [
    true,
    plot(years, { "Retail revenue": [10, 20] }),
    "Wholesale revenue is unavailable.\nRetail revenue\n2022: 10\n2023: 20",
  ],
  [
    true,
    plot(years, { "Retail revenue": [10, 20] }),
    "Retail revenue was 10 in 2022 and 20 in 2023. Retail revenue is unavailable for 2024.",
  ],
  [false, plot(years, { Costs: [10, 20] }), "Costs fell and sales were 10 in 2022 and 20 in 2023."],
  [
    false,
    plot(years, { Costs: [10, 20] }),
    "Sales were 10 in 2022 and 20 in 2023, and costs rose.",
  ],
  [
    false,
    plot(years, { Revenue: [10, 20] }),
    "Revenue grew.\nCosts were 10 in 2022 and 20 in 2023.",
  ],
  [true, plot(years, { Revenue: [10, 20] }), "Revenue grew.\nIt was 10 in 2022 and 20 in 2023."],
  [
    true,
    plot(years, { "Crop yield": [10, 20] }),
    "Crop yield rose with nitrogen. The yield was 10 in 2022 and 20 in 2023.",
  ],
  [
    true,
    plot(years, { Students: [120, 150] }),
    "There were 120 students in 2022 and 150 students in 2023.",
  ],
  [true, plot(years, { Enrolment: [120, 150] }), "Enrolment in 2022 and 2023 was 120 and 150."],
  [
    true,
    plot(years, { Enrolment: [120, 150] }),
    "Enrolment was 120 in 2022 and rose to 150 in 2023.",
  ],
  [true, plot(["East", "West"], { Sales: [10, 20], Costs: [30, 40] }), regions],
  [false, plot(["East", "West"], { Sales: [30, 40], Costs: [10, 20] }), regions],
  [false, plot(["East", "West"], { Sales: [30, 40] }), regions],
  [
    false,
    plot(years, { Retail: [10, 5], Wholesale: [20, 6] }),
    "In 2022 retail and wholesale were 10 and 20. In 2023 retail and wholesale were 5 and 6. Wholesale is unavailable.",
  ],
  [
    true,
    plot(years, { Retail: [10, 5], Wholesale: [20, 6] }),
    "In 2022 retail and wholesale were 10 and 20. In 2023 retail and wholesale were 5 and 6.",
  ],
];

it("never plots a value in another unit or for a series the source has no value for", () => {
  const wrong = chartCases.filter(([accepted, c, source]) => !problem(c, source) !== accepted);
  expect(wrong).toEqual([]);
});

it("draws no direct link for one that the source calls indirect or routes through a label", () => {
  const drawn = (source: string, labels = ["Alpha", "Beta", "Gamma"], to = 1) =>
    supported(
      diagram(
        "network",
        labels,
        labels.length === 2
          ? [[0, 1]]
          : [
              [0, to],
              [1, 2],
            ],
      ),
      source + " Beta connects to Gamma.",
    );
  for (const source of [
    "Alpha connects to Beta only indirectly via Gamma.",
    "There is an indirect link from Alpha to Beta.",
  ]) {
    expect(drawn(source), source).toBe(false);
    expect(drawn(source, ["Alpha", "Beta"]), source).toBe(false);
  }
  for (const source of ["Alpha connects to Beta via Gamma.", "Alpha connects via Gamma to Beta."])
    expect(drawn(source), source).toBe(false);
  for (const source of [
    "Alpha connects to Beta via port 80.",
    "Alpha connects to Beta directly, not indirectly.",
    "Alpha connects to Beta and indirectly to Gamma.",
  ])
    expect(drawn(source), source).toBe(true);
  expect(drawn("Alpha connects via Beta and to Gamma.", undefined, 2)).toBe(true);
});

it("keeps every fallback for a chart or a diagram to the pairs the source states", () => {
  const settle = (kind: "chart" | "diagram", draft: object, source: string) =>
    settleVisual(
      [draftVisual.parse(draft)],
      {
        id: crypto.randomUUID(),
        title: "Results",
        layout: "titleAndContent",
        body: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Compare" }] }] },
        sourceReferences: [],
      },
      { kind, description: "Results" },
      passages(source),
      "academic-clean",
      undefined,
      undefined,
      undefined,
    );
  const table = (sales: string[], costs: string[]) => ({
    header: ["", "Sales", "Costs"],
    rows: ["East", "West"].map((name, i) => [name, sales[i]!, costs[i]!]),
  });
  const right = table(["10", "20"], ["30", "40"]);
  const swapped = table(["30", "40"], ["10", "20"]);
  // Neither draft has a chart type, so both can only become a table.
  const draft = (sales: number[], costs: number[]) => ({
    categories: ["East", "West"],
    series: [
      { name: "Sales", values: sales },
      { name: "Costs", values: costs },
    ],
  });
  expect(settle("chart", draft([10, 20], [30, 40]), regions)).toEqual({ kind: "table", ...right });
  expect(settle("chart", draft([30, 40], [10, 20]), regions)).toBeUndefined();
  expect(settle("chart", draft([10, 20], [30]), regions)).toBeUndefined();
  // The same values written as a table in the first place.
  expect(settle("chart", right, regions)).toEqual({ kind: "table", ...right });
  expect(settle("chart", swapped, regions)).toBeUndefined();
  // Unlike a chart, a table can hold two units.
  const units = {
    header: ["Sample", "Mass (kg)", "Time (ms)"],
    rows: [
      ["A1", "10", "20"],
      ["B1", "30", "40"],
    ],
  };
  const listed =
    "Each sample ran once. A1 mass 10 kg. A1 time 20 ms. B1 mass 30 kg. B1 time 40 ms.";
  expect(settle("chart", units, listed)).toEqual({ kind: "table", ...units });

  const link = { labels: ["Alpha", "Beta"], links: [{ from: 0, to: 1 }] };
  expect(settle("diagram", link, "Alpha leads to Beta.")).toMatchObject(link);
  expect(settle("diagram", link, "Alpha does not connect to Beta.")).toBeUndefined();
});
