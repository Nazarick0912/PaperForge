import { SourceDocumentSchema } from "@paperforge/shared";
import { paper, withTable, type Example } from "./exam-structural-sources.js";

export function pages(...blocks: string[][]) {
  const doc = paper(blocks.flat());
  let i = 0;
  for (const [page, lines] of blocks.entries())
    for (const _line of lines) {
      doc.segments[i]!.locator = { kind: "pdf-page", pageNumber: page + 1 };
      doc.ingestion!.segmentEvidence[i++]!.provenance = {
        kind: "pdf",
        pageNumber: page + 1,
        granularity: "page",
      };
    }
  return SourceDocumentSchema.parse(doc);
}
const head = ["Section A", "Answer all questions."];
const letters = Array.from("abcdefg", (x) => "(" + x + ") [1 mark]");
const seven = [100, 100, 100, 100, 100, 100, 100];
export const incomplete = paper([
  ...head,
  "Q1 [2 marks]",
  "Q2 [3 marks]",
  "Required total: 5 marks",
]);
incomplete.status = "partial";
incomplete.warnings.push({
  code: "OTHER_LIMITATION",
  message: "A block of content could not be recovered.",
});

// Recreated acceptance paper. Each block corresponds to a physical page.
const systems = pages(
  [
    "Examination title: Distributed information systems",
    ...head,
    "Question 1 A hospital runs an appointment system with separate services for reception and billing.",
    "Describe one failure that can leave the two services with different records for the same patient. [4 marks]",
    "Question 2 An administrator proposes rebuilding the patient search index after every single update.",
    "(a) Explain how this would affect the response time seen at the reception desk. [2 marks]",
    "(b) Suggest a different update strategy that preserves the ordering of equal keys and justify it. [3 marks]",
    "Question 3 Consider a network link with a high propagation delay and a small packet loss rate.",
    "Explain how the choice of acknowledgement interval changes the throughput of a file transfer. [5 marks]",
    "Question 4 A department collects measurements from battery powered sensors in several remote locations.",
    "(a) Describe how to distinguish delayed reports from duplicate transmissions. [3 marks]",
    "(b) Explain when the server can safely discard its record of previously received messages. [3 marks]",
  ],
  [
    "Section A",
    "Question 5 A cache has space for exactly three pages. Its input is a repeating scan of four pages.",
    "Compare two replacement algorithms and explain why the access pattern matters in this particular case. [6 marks]",
    "Question 6 A monitoring service publishes a graph of the average response time every fifteen minutes.",
    "Explain how sampling bias could hide a service outage. Specify an additional measurement and justify its use.",
    "[6 marks]",
    "Section required total: 32 marks",
    "Section B",
    "Answer any two of the three questions.",
    "Question 7 A supplier accepts orders from several branches. A simultaneous sale of the last item is possible.",
    "(a) Specify an invariant that prevents the system from promising more stock than it holds. [4 marks]",
    "(b) Consider a protocol in which a reservation expires if payment is delayed.",
    "(i) Trace the effect of a payment confirmation received immediately after expiry. [3 marks]",
    "(ii) Propose a recovery procedure that preserves your invariant and justify the order of operations. [5 marks]",
  ],
  [
    "Section B",
    "Question 8 A team wants to replace a shared database with an event log replicated at three sites.",
    "Explain the tradeoffs in supporting disconnected operation during a network partition.",
    "Describe the recovery sequence for a site that reconnects after two other sites have accepted updates.",
    "State all assumptions about the order of events and describe how the design avoids losing accepted writes.",
    "[12 marks]",
    "Question 9 Two versions of a booking application must share a queue during a rolling upgrade.",
    "(a) Design a message format that permits readers to ignore fields they do not yet understand. [6 marks]",
    "(b) Show how a worker crash can cause the same booking to be processed twice. Provide a remedy. [6 marks]",
    "Section offered total: 36 marks",
    "Section required total: 24 marks",
  ],
  [
    "Section C",
    "Answer both questions.",
    "Question 10 A university operates an online laboratory service shared by several faculties.",
    "(a) Establish a fairness criterion for allocating the limited pool of machines to waiting classes.",
    "[6 marks]",
    "(b) Explain how to measure the effect of your criterion on classes of different sizes.",
    "Specify a workload and a baseline against which the scheduling policy can be evaluated.",
    "[8 marks]",
    "Question 11 A public transport operator needs an audit trail of payment adjustments.",
    "Design a service that records adjustments during network failures and supports later review.",
    "Discuss recovery from a failed terminal, explain how a disputed adjustment can be traced to its origin,",
    "and give a test that would detect the loss of a confirmed adjustment during recovery.",
    "[14 marks]",
    "Section required total: 28 marks",
    "Paper offered total: 96 marks",
    "Paper required total: 84 marks",
  ],
);

export const corrections: Example[] = [
  {
    key: "A",
    source: paper([
      ...head,
      "Question 1 A classroom system records a stream of observations at different rates for each participant.",
      "Describe the assumptions needed to compare those streams without introducing bias in favour of frequent reports.",
      "[6 marks]",
      "Question 2 Explain how delayed reports affect this comparison. Give a worked example and state its limitations. [6 marks]",
      "Question 3 Design a different sampling scheme and justify its use under a fixed storage budget. Discuss fairness and accuracy separately.",
      "[8 marks]",
    ]),
    tree: [[600, 600, 800]],
    policies: ["all"],
    printed: [],
    issues: [],
    totals: [2000, 2000],
  },
  {
    key: "B",
    source: paper([
      ...head,
      "1. Compare [4 marks]",
      "2. Explain the discrepancy",
      "3. Infer [5 marks]",
    ]),
    tree: [[400, 500]],
    policies: ["all"],
    printed: [],
    issues: ["B:UNREADABLE_STRUCTURE"],
  },
  {
    key: "C1",
    source: paper([...head, "Q1", ...letters, "(h) [1 mark]", "(i) [1 mark]", "(j) [1 mark]"]),
    tree: [[[...seven, 100, 100, 100]]],
    policies: ["all"],
    printed: [],
    issues: [],
    totals: [1000, 1000],
  },
  {
    key: "C2",
    source: paper([
      ...head,
      "Q1",
      ...letters,
      "(h)",
      "    (i) [1.25 marks]",
      "    (ii) [1.75 marks]",
    ]),
    tree: [[[...seven, [125, 175]]]],
    policies: ["all"],
    printed: [],
    issues: [],
    totals: [1000, 1000],
  },
  {
    key: "D",
    source: paper([
      ...head,
      "Q1",
      "Choose two algorithms and compare them.",
      "[5 marks]",
      "Q2 Select three examples. [5 marks]",
      "Section B",
      "Choose two questions.",
      "Q3 [12.5] Q4 [12.5] Q5 [12.5]",
    ]),
    tree: [
      [500, 500],
      [1250, 1250, 1250],
    ],
    policies: ["all", "choose2"],
    printed: [],
    issues: [],
    totals: [4750, 3500],
  },
  {
    key: "E",
    source: paper([
      "Section A",
      "Answer Question 1 and any two remaining questions.",
      "Q1 [2] Q2 [3] Q3 [3] Q4 [3]",
      "Section B",
      "Answer any two questions, one from each group.",
      "Q1 [4] Q2 [4] Q3 [4]",
    ]),
    tree: [
      [200, 300, 300, 300],
      [400, 400, 400],
    ],
    policies: ["?", "?"],
    printed: [],
    issues: ["B:UNSUPPORTED_OPTIONAL_PATTERN"],
  },
  {
    key: "F",
    source: pages(
      [...head, "Question 1 Analyse the trace."],
      [
        "Section A",
        "Question 1 (continued)",
        "Explain the result.",
        "[6 marks]",
        "Q2 [4 marks]",
        "Section B",
        "Answer all",
        "Q1 [5] Q2 [5]",
      ],
    ),
    tree: [
      [600, 400],
      [500, 500],
    ],
    policies: ["all", "all"],
    printed: [],
    issues: [],
    totals: [2000, 2000],
  },
  {
    key: "G",
    source: paper([...head, "Q1 [6 marks]", "(a) [3] (b) [4]", "Section required total: 8 marks"]),
    tree: [[[300, 400]]],
    policies: ["all"],
    printed: ["required:800", "required:600"],
    issues: ["B:GROUP_TOTAL_MISMATCH", "B:SECTION_TOTAL_MISMATCH"],
    totals: [700, 700],
  },
  {
    key: "H",
    source: incomplete,
    tree: [[200, 300]],
    policies: ["all"],
    printed: ["required:500"],
    issues: ["B:UNREADABLE_STRUCTURE"],
    totals: [500, 500],
  },
  {
    key: "I",
    source: withTable(paper([...head, "Q1", "Q2", "Section B", "Answer all", "Q1", "Q2"]), [
      ["Question", "Marks"],
      ["1", "4"],
      ["2", "6"],
      ["1", "7"],
      ["2", "3"],
    ]),
    tree: [
      [null, null],
      [null, null],
    ],
    policies: ["all", "all"],
    printed: [],
    issues: ["B:UNREADABLE_STRUCTURE", "B:MISSING_MARKS"],
  },
  {
    key: "J",
    source: paper([
      ...head,
      "Question 1 Review the following program.",
      'Sample log: print("Question 2"); value = records[3]',
      'Explain why "Question 2" appears in this output.',
      "Compare your answer with Question 3 in the notes.",
      "[5 marks]",
      "Question 2 State a limitation. [4 marks]",
    ]),
    tree: [[500, 400]],
    policies: ["all"],
    printed: [],
    issues: [],
    totals: [900, 900],
  },
  {
    key: "K",
    source: systems,
    tree: [
      [400, [200, 300], 500, [300, 300], 600, 600],
      [[400, [300, 500]], 1200, [600, 600]],
      [[600, 800], 1400],
    ],
    policies: ["all", "choose2", "all"],
    printed: [
      "offered:9600",
      "required:8400",
      "required:3200",
      "offered:3600",
      "required:2400",
      "required:2800",
    ],
    issues: [],
    totals: [9600, 8400],
  },
];
