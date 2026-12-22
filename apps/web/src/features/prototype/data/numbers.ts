import { networks, type NetworkId } from "../figures/networks";
import type { ExamQuestion, QuizQuestion } from "../types";
import { rowKey } from "./index";

export function newNetwork(q: ExamQuestion, used: ExamQuestion[]) {
  const id = (
    [
      "delivery-fees",
      "repair-costs",
      "courier-routes",
      "rail-pass",
      "weighted-graph",
    ] as NetworkId[]
  ).find((id) => q.figureId !== id && !used.some((u) => u.figureId === id));
  if (!id) return;
  const { vertices, edges } = networks[id];
  const size = Object.keys(vertices).length;
  const adjacent = edges
    .filter(([u, v]) => u === "C" || v === "C")
    .map(([u, v, w]) => (u === "C" ? v : u) + " (" + w + ")");
  const next = structuredClone(q);
  next.figureId = id;
  next.stem =
    "Each link in this " + size + "-station network carries the same fare in both directions.";
  const [list, storage] = next.parts;
  if (!list || !storage || list.marking.length !== 2 || storage.marking.length !== 3) return;
  list.marking[0]!.text = "The neighbours and weights are " + adjacent.join(", ") + ".";
  list.marking[1]!.text = "The degree of C is " + adjacent.length + ".";
  storage.stem =
    "Count the neighbour entries across all lists and the cells of a full adjacency matrix.";
  storage.marking[0]!.text = "There are " + edges.length + " distinct links.";
  storage.marking[1]!.text = "Two entries per link give " + 2 * edges.length + " entries.";
  storage.marking[2]!.text =
    "The matrix has " + size + " rows and columns, giving " + size * size + " cells.";
  next.origin = "a1-n";
  return next;
}

const calculations: Record<string, [prompt: string, correct: string, working: string]> = {
  aq1: [
    "How many edges are needed to connect five sites in a tree?",
    "4",
    "A tree on five vertices uses $5-1=4$ edges.",
  ],
  aq3: [
    "If $d(v)=7$ and $d(u)=1$, what is the new estimate for $v$ after relaxing an edge of cost 3 from $u$?",
    "4",
    "The candidate is $1+3=4$, smaller than 7.",
  ],
  aq6: [
    "What is the edge height of a perfect binary tree with 31 nodes?",
    "4",
    "Solving $2^{h+1}-1=31$ gives $h=4$.",
  ],
  aq21: [
    "How many ordered pairs of distinct records can be drawn from five records?",
    "20",
    "There are five choices for the first record and four remaining choices for the second, giving 20.",
  ],
  lq1: [
    "A matrix takes $(3,1)^T$ to $(6,2)^T$. Which eigenvalue does this show?",
    "$2$",
    "The scale factor on this vector is 2.",
  ],
  lq3: [
    "A two by two matrix has eigenvalues 1 and 5. Find its determinant.",
    "5",
    "Multiply the two eigenvalues to get 5.",
  ],
  lq4: [
    "A map from $\\mathbb R^8$ has rank 3. What is the nullity?",
    "5",
    "Subtract rank 3 from domain dimension 8.",
  ],
  bq3: [
    "How many sodium ions leave in two complete cycles of a sodium-potassium pump?",
    "6",
    "Three ions leave per cycle, giving six in two cycles.",
  ],
  bq5: [
    "For a limiting rate of 40, what is the Michaelis–Menten rate at $[S]=K_m$?",
    "20",
    "At the half-rate concentration the rate is $40/2=20$.",
  ],
  bq6: [
    "A potato cylinder rises from 5.00 g to 5.20 g. What is the percentage gain?",
    "4%",
    "The gain of 0.20 g divided by 5.00 g is 0.04, or 4%.",
  ],
  mq1: [
    "What price clears a market with $Q_d=80-2P$ and $Q_s=2P$?",
    "RM 20",
    "Equating the quantities gives $4P=80$, so the price is RM 20.",
  ],
  mq4: [
    "A unit tax of RM 6 applies to 50 sales. What does the government collect?",
    "RM 300",
    "The government collects $6(50)=300$ RM.",
  ],
  mq6: [
    "Linear demand intercepts the price axis at RM 45. At RM 30 buyers take 60 units. Find consumer surplus.",
    "RM 450",
    "The triangle has area $60(45-30)/2=450$ RM.",
  ],
};
export function newNumbers(q: QuizQuestion) {
  const key = rowKey(q.origin);
  const values = key && calculations[key];
  if (!values || q.type !== "mcq" || q.origin?.endsWith("-n")) return;
  const [prompt, correct, explanation] = values;
  const choice = q.choices.find((c) => c.text === correct);
  if (!choice) return;
  return { ...q, prompt, explanation, correctChoiceId: choice.id, origin: key + "-n" };
}
