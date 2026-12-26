import {
  layoutHoldsVisual,
  SlideDiagramSchema,
  slideVisual,
  type Slide,
  type SlideChart,
  type SlideDiagram,
} from "@paperforge/shared";
import { z } from "zod";
import { ServiceError } from "../../services/errors.js";

type Structure = SlideDiagram["structure"];

/** What the lecturer selected and the change they asked for. A request without it rewrites text. */
export const refineSchema = z
  .strictObject({
    selection: z.enum(["text", "visual"]),
    action: z
      .enum([
        "rewrite",
        "to-table",
        "to-chart",
        "to-diagram",
        "diagram-style",
        "to-text",
        "simplify-visual",
        "custom",
      ])
      .default("custom"),
    diagramStructure: SlideDiagramSchema.shape.structure.optional(),
  })
  .refine(
    ({ selection, action }) =>
      selection === "visual"
        ? action !== "rewrite"
        : !["diagram-style", "to-text", "simplify-visual"].includes(action),
    { path: ["action"], message: "Choose an action that suits the selection" },
  )
  .refine(
    ({ action, diagramStructure }) =>
      action === "diagram-style"
        ? diagramStructure !== undefined
        : action === "to-diagram" || diagramStructure === undefined,
    { path: ["diagramStructure"], message: "Choose a structure for a diagram only" },
  );
export type SlideRefinement = z.infer<typeof refineSchema>;

/** Visuals the model can write. A source figure needs its stored image, so it is never a target. */
export type WrittenVisual = "table" | "chart" | "diagram" | "maths" | "code";

export interface RefinePlan {
  /** What the change starts from. A visual leaves the slide text as it is. */
  from: "text" | "visual";
  to: WrittenVisual | "text";
  structure?: Structure;
  chartType?: SlideChart["chartType"];
  simplify?: boolean;
}

/** Names a visual in messages. */
export const visualNames = {
  table: "a table",
  chart: "a chart",
  diagram: "a diagram",
  maths: "a formula",
  code: "a code excerpt",
  figure: "a figure",
};

// Words that name each target in a typed request. Adding a kind here makes it reachable by typing.
const heads: [RefinePlan["to"] | "unsupported", string][] = [
  ["diagram", "diagrams?|flow[ -]?charts?|cycle|hierarchy|process|tree|timelines?|network"],
  ["chart", "charts?|graphs?|plots?|curves?"],
  ["table", "tables?"],
  ["code", "code"],
  ["maths", "equation|formula|maths?"],
  ["text", "bullet(?:ed)?[ -](?:points?|lists?)|bullets|lists?|points|text|prose|paragraphs?"],
  [
    "unsupported",
    "histograms?|heat ?maps?|images?|pictures?|photos?|illustrations?|infographics?|mind ?maps?|videos?|animations?",
  ],
];
const structures: [Structure, RegExp][] = [
  ["cycle", /\b(?:cycle|cyclic(?:al)?|circular|loop)\b/u],
  ["hierarchy", /\b(?:hierarch\w*|tree|org|organi[sz]ation(?:al)?)\b/u],
  ["timeline", /\btimelines?\b/u],
  ["network", /\b(?:network|nodes?)\b/u],
  ["comparison", /\bcomparison\b/u],
  ["process", /\b(?:process|flow\w*|sequence|step\S*)\b/u],
];
const chartTypes: [SlideChart["chartType"], RegExp][] = [
  ["bar", /\b(?:bar|column)\b/u],
  ["curve", /\b(?:curves?|curved|smooth)\b/u],
  ["line", /\bline\b/u],
];
const otherCharts =
  /\b(?:pie|donut|doughnut|scatter|radar|bubble|area|stacked|gantt|box|funnel|waterfall|candlestick)\b/u;
const styles = [
  ...structures.map(([, words]) => words.source),
  ...chartTypes.map(([, words]) => words.source),
  otherCharts.source,
].join("|");
const qualities =
  "simpler?|basic|plain|minimal|clean(?:er)?|clear(?:er)?|neat(?:er)?|compact|concise|brief|short(?:er)?|small(?:er)?|large(?:r)?|quick|detailed|colou?rful|labell?ed|horizontal|vertical";
const kinds = heads.map(([, words]) => words).join("|");
// "In a table about cats" names a table. "An example about a table" does not.
const small =
  "(?:about|of|for|from|to|into|in|on|as|with|by|and|or|the|an?|that|which|like|using|than|this|it|show|explain|describe|include|mention|match|fit)";
const words = (most: number) => `(?:(?!${small}\\b)[\\p{L}\\d'’-]+\\s+){0,${most}}?`;
// "A process diagram" is a diagram. "A process step" and "a table caption" are not visuals.
const ending =
  "\\b(?![-'’])(?!\\s+(?:of contents|captions?|titles?|labels?|headings?|headers?|rows?|columns?|cells?|names?|values?|data|steps?|stages?|examples?|diagrams?|charts?|graphs?|plots?|tables?))";
// "A bar or line chart" offers two charts. "A sentence or remove table" offers none, so only a word
// that describes a visual can come before "or" without naming a kind.
const lead = `(?:${words(2)}(?:${styles}|${qualities})\\s+or\\s+(?:an?\\s+)?)`;
const other = `(?:\\s+or\\s+(?:an?\\s+)?${lead}{0,3}${words(3)}(?:${kinds}|comparison)${ending})`;
const option = `${words(3)}(?:${kinds})${ending}`;
const phrase = `(?<phrase>${lead}{0,3}${option}${other}{0,3})`;
const offeredKind = new RegExp(`(?<=^|\\s)(?:${kinds})$`, "u");
// "A bar, line or curve chart" is one offer, so its commas must not split it into clauses.
const listed = `\\b(?:${styles}|${kinds})\\b(?:\\s+(?:${kinds})\\b)?`;
const listItem = new RegExp(`^(?:an? )?${listed}$`, "u");
const listEnd = new RegExp(`^(?:an? )?${listed} or\\b`, "u");
// What a request rules out, with every alternative: "instead of a bar or line chart".
const excluded = new RegExp(
  "\\b(?:instead of|rather than|(?<!\\bdo )not)\\s+(?:(?:an?|the|this)\\s+)?" +
    `(?:${lead}{1,3}${option}${other}{0,3}|${option}${other}{1,3}|[\\p{L}-]+)`,
  "gu",
);
const negation = /\b(?:don['’]?t|do not|never|without|avoid)\b/u;
const conversion = new RegExp(
  "\\b(?<how>turn|convert|change|transform|make|switch|recast|reformat|format|restyle|rework|redraw|draw|show|present|display|put|express|rewrite|replace|summari[sz]e|organi[sz]e|arrange|structure|explain|illustrate|lay|visuali[sz]e|plot|graph)\\b" +
    "(?<object>.*?)\\b(?:(?:into|to|as)\\s+(?:an?\\s+)?|(?:in|with|by|using)\\s+an?\\s+)" +
    phrase,
  "u",
);
const creation = new RegExp(
  "\\b(?<verb>make|create|draw|build|add|insert|include|give|want|need|use|generate|produce)\\s+" +
    `(?<object>(?:(?:this|that|the|these|those|it|me|us)\\s+)?${words(2)})an?\\s+` +
    phrase,
  "u",
);
const fragment = new RegExp(
  `^(?<prefix>(?:(?:back\\s+)?(?:as|in|into|to)\\s+)?(?:an?\\s+)?)${phrase}(?:\\s+please)?$`,
  "u",
);
const simplification = new RegExp(
  "^(?:please\\s+)?(?:(?:simplify|shorten|trim|reduce|condense|streamline)\\s+(?<object>(?:this|the|that)\\s+[\\p{L}]+)\\b" +
    "|make\\s+(?<other>(?:this|the|that)\\s+[\\p{L}]+)\\s+(?:simpler|smaller|shorter|clearer))",
  "u",
);

/** Lists the visuals in a matched phrase, in the order offered. */
function readOffers(phrase: string) {
  const offers: (Pick<RefinePlan, "structure" | "chartType"> & {
    to: RefinePlan["to"] | "unsupported";
    name: string;
  })[] = [];
  // In "a comparison or process diagram", the first option takes its kind from the second.
  let name = "comparison";
  for (const option of phrase.split(/\s+or\s+(?:an?\s+)?/u).reverse()) {
    const own = offeredKind.exec(option)?.[0];
    name = own ?? name;
    const shape = structures.find(([, words]) => words.test(option))?.[0];
    const type = chartTypes.find(([, words]) => words.test(option))?.[0];
    const otherChart = otherCharts.exec(option)?.[0];
    // "A simple or clean diagram" offers one diagram.
    if (!own && !shape && !type && !otherChart) continue;
    const kind =
      heads.find(([, words]) => new RegExp(`^(?:${words})$`, "u").test(name))?.[0] ?? "diagram";
    const unsupported = kind === "chart" && otherChart;
    // "An org chart" and "a network graph" are diagrams. "A comparison chart" compares values.
    const drawn = shape && shape !== "comparison" && kind === "chart";
    const to = unsupported ? "unsupported" : drawn ? "diagram" : kind;
    offers.unshift({
      to,
      name: unsupported ? unsupported + " " + name : name,
      structure: to === "diagram" ? shape : undefined,
      chartType: to === "chart" ? type : undefined,
    });
  }
  return offers;
}

/** The value every option shares. Undefined leaves the choice to the model and its evidence. */
function shared<T>(values: T[]) {
  return values.every((value) => value === values[0]) ? values[0] : undefined;
}

function splitCommaClauses(sentence: string) {
  const parts = sentence.split(",").map((part) => part.trim());
  const clauses: string[] = [];
  for (let start = 0; start < parts.length;) {
    let end = start + 1;
    while (end < parts.length && listItem.test(parts[end]!)) end++;
    const run = parts.slice(start, end);
    const tail = parts[end];
    const oxford = tail?.match(/^or\b */u);
    if (tail && (oxford || listEnd.test(tail))) {
      // The first item can follow a command. A style and a kind are at most two words each.
      const suffix = run[0]!.split(" ").slice(-4);
      if (!suffix.some((_, index) => listItem.test(suffix.slice(index).join(" "))))
        clauses.push(run.shift()!);
      if (run.length > (oxford ? 1 : 0)) {
        clauses.push([...run, oxford ? tail.slice(oxford[0].length) : tail].join(" or "));
        start = end + 1;
        continue;
      }
    }
    for (const part of run) clauses.push(part);
    start = end;
  }
  return clauses;
}

function readRequest(instructions: string) {
  const clauses = instructions
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\beither\s+/gu, "")
    .replace(/:\s*\n\s*/gu, ": ")
    .split(/[.;!?\n]+/u)
    .flatMap((sentence) => {
      let afterNegation = false;
      return sentence
        .replace(/\s+/gu, " ")
        .split(":")
        .flatMap(splitCommaClauses)
        .map((part, index) => {
          const clause = {
            text: part.replace(excluded, " ").replace(/\s+/gu, " ").trim(),
            afterNegation,
            followsClause: index > 0,
          };
          afterNegation ||= negation.test(part);
          return clause;
        });
    });
  for (const pattern of [conversion, creation, fragment])
    for (const { text: clause, afterNegation, followsClause } of clauses) {
      if (pattern === fragment && afterNegation) continue;
      const match = pattern.exec(clause);
      if (!match) continue;
      const end = match.index + match[0].length;
      if (negation.test(clause.slice(0, end))) continue;
      const wording = match.groups!.phrase!;
      const offers = readOffers(wording);
      // In "Shorten titles, charts or diagrams", the list continues the preceding command.
      if (pattern === fragment && followsClause && !match.groups!.prefix && offers.length > 1)
        continue;
      const { to, name } = offers.find(({ to }) => to !== "unsupported") ?? offers[0]!;
      const options = offers.filter((option) => option.to === to);
      const structure = shared(options.map(({ structure }) => structure));
      const chartType = shared(options.map(({ chartType }) => chartType));
      const verb = match.groups!.verb ?? "make";
      // "Make this a cycle" asks for a diagram. "Give a process for solving it" asks for text.
      const styleOnly =
        to === "diagram" && !options.some(({ name }) => /diagram|chart|graph|timeline/u.test(name));
      if (
        styleOnly &&
        (!/^(?:make|create|draw|build)$/u.test(verb) ||
          !/\ban?\s+$/u.test(clause.slice(0, end - wording.length)) ||
          !/^(?:$|\s+(?:with|showing|please|instead|now)\b)/u.test(clause.slice(end)))
      )
        continue;
      return {
        to,
        name,
        structure,
        chartType,
        object: (match.groups!.object ?? "").trim(),
        /** "Change this to a cycle" can restyle a diagram that is already there. */
        styleOnly,
        adds: /^(?:add|insert|include)$/u.test(verb),
        explains: /^(?:explain|summari[sz]e)$/u.test(match.groups!.how ?? ""),
      } as const;
    }
  for (const { text: clause } of clauses) {
    const { object, other } = simplification.exec(clause)?.groups ?? {};
    if (object ?? other) return { simplify: true, object: (object ?? other)! } as const;
  }
  return undefined;
}

/** How a request refers to the slide's visual, if it does. */
function reference(object: string, kind: keyof typeof visualNames) {
  const names = heads
    .filter(
      ([head]) =>
        head === kind || (kind === "figure" && (head === "unsupported" || head === "chart")),
    )
    .map(([, words]) => words);
  const name = `(?:${["visual", ...(kind === "figure" ? [kind] : []), ...names].join("|")})\\b`;
  // "This process diagram" is the visual itself. "The paragraph about the table" mentions it.
  if (new RegExp(`^(?:(?:this|that|the|my|our)\\s+)?${words(2)}${name}$`, "u").test(object))
    return "names";
  return new RegExp("\\b" + name, "u").test(object) ? "mentions" : undefined;
}

function refuse(reason: string): never {
  throw new ServiceError("INVALID_INPUT", reason + " The slide wasn't changed.");
}

/** Works out which visual change was asked for. Undefined means an ordinary text rewrite. */
export function planRefinement(
  slide: Slide,
  { selection, action, diagramStructure }: SlideRefinement,
  instructions: string,
): RefinePlan | undefined {
  const visual = slideVisual(slide);
  if (action === "rewrite") return;
  if (selection === "visual" && !visual) refuse("This slide no longer has a visual.");
  const current = visual && visual.kind !== "figure" ? visual.kind : undefined;
  const restyle = visual?.kind === "diagram" ? visual.structure : undefined;

  function planned(): RefinePlan | undefined {
    switch (action) {
      case "to-table":
        return { from: selection, to: "table" };
      case "to-chart":
        return { from: selection, to: "chart" };
      case "to-diagram":
        return { from: selection, to: "diagram", structure: diagramStructure };
      case "to-text":
        return { from: "visual", to: "text" };
      case "diagram-style":
        if (!restyle) refuse("Only a diagram has a style such as a process or a timeline.");
        return { from: "visual", to: "diagram", structure: diagramStructure };
      case "simplify-visual":
        if (!current) refuse("A figure from your source can't be simplified.");
        return { from: "visual", to: current, structure: restyle, simplify: true };
    }
    const request = readRequest(instructions);
    let from = selection;
    if (selection === "text") {
      // With the text selected, only a clear request for another kind of visual changes one.
      // Everything else rewrites the text, so the visual is never removed or simplified.
      if (!request?.to || request.to === "text") return;
      const refers = visual && reference(request.object, visual.kind);
      if (refers === "mentions" || (refers && request.explains)) return;
      const implied = restyle && request.styleOnly && /^(?:this|that|it)?$/u.test(request.object);
      if (refers || implied) from = "visual";
    }
    if (request?.to) {
      if (request.to === "unsupported")
        refuse(
          `Refine can't make ${request.name.replace(/s$/u, "")}s yet. Ask for a bar, line or curve chart, a table, a diagram or bullet points.`,
        );
      if (request.to === "text") return { from: "visual", to: "text" };
      if (request.adds && visual && from === "text")
        refuse(
          `A slide holds one visual, and this one already has ${visualNames[visual.kind]}. Select the visual to change it, or remove it first.`,
        );
      const { to, structure, chartType } = request;
      return { from, to, structure, chartType };
    }
    if (!current)
      refuse(
        "This figure comes from your source, so Refine can't redraw it. Choose another figure from Visual, or ask for a chart, a table, a diagram or bullet points.",
      );
    return { from: "visual", to: current, structure: restyle, simplify: !!request };
  }

  const plan = planned();
  if (plan && !layoutHoldsVisual(slide.layout))
    refuse("This layout can't hold a visual. Change this slide's layout to Content first.");
  // Two columns have no single block of text to replace with a visual or to add points to.
  if (plan && slide.layout === "twoColumn" && (plan.from === "text" || plan.to === "text"))
    refuse(
      "Refine can't move content between two columns and a visual. Change this slide's layout to Content first.",
    );
  return plan;
}
