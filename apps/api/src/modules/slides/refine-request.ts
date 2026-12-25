import { SlideDiagramSchema, type Slide, type SlideDiagram } from "@paperforge/shared";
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
export type WrittenVisual = "table" | "diagram" | "maths" | "code";

export interface RefinePlan {
  /** What the change starts from. A visual leaves the slide text as it is. */
  from: "text" | "visual";
  to: WrittenVisual | "text";
  structure?: Structure;
  simplify?: boolean;
}

/** Names a visual in messages. */
export const visualNames = {
  table: "a table",
  diagram: "a diagram",
  maths: "a formula",
  code: "a code excerpt",
  figure: "a figure",
};

// Words that name each target in a typed request. Adding a kind here makes it reachable by typing.
const heads: [RefinePlan["to"] | "unsupported", string][] = [
  ["diagram", "diagrams?|flow[ -]?charts?|cycle|hierarchy|process|tree"],
  ["table", "tables?"],
  ["code", "code"],
  ["maths", "equation|formula|maths?"],
  ["text", "bullet(?:ed)?[ -](?:points?|lists?)|bullets|lists?|points|text|prose|paragraphs?"],
  [
    "unsupported",
    "charts?|graphs?|plots?|images?|pictures?|photos?|illustrations?|infographics?|timelines?|mind ?maps?|videos?|animations?",
  ],
];
const structures: [Structure, RegExp][] = [
  ["cycle", /\b(?:cycle|cyclic(?:al)?|circular|loop)\b/u],
  ["hierarchy", /\b(?:hierarch\w*|tree|org|organi[sz]ation(?:al)?)\b/u],
  ["process", /\b(?:process|flow\w*|sequence|step\S*)\b/u],
];
const head = `(?<head>${heads.map(([, words]) => words).join("|")})`;
// "In a table about cats" names a table. "An example about a table" does not.
const small =
  "(?:about|of|for|from|to|into|in|on|as|with|by|and|or|the|an?|that|which|like|using|than|this|it|show|explain|describe|include|mention|match|fit)";
const words = (most: number) => `(?:(?!${small}\\b)[\\p{L}\\d'’-]+\\s+){0,${most}}?`;
// "A process diagram" is a diagram. "A process step" and "a table caption" are not visuals.
const ending =
  "\\b(?![-'’])(?!\\s+(?:of contents|captions?|titles?|labels?|headings?|headers?|rows?|columns?|cells?|names?|values?|data|steps?|stages?|examples?|diagrams?|charts?))";
const phrase = `(?<phrase>${words(3)}${head})${ending}`;
const conversion = new RegExp(
  "\\b(?<how>turn|convert|change|transform|make|switch|recast|reformat|format|restyle|rework|redraw|draw|show|present|display|put|express|rewrite|replace|summari[sz]e|organi[sz]e|arrange|structure|explain|illustrate|lay|visuali[sz]e)\\b" +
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
  `^(?:(?:back\\s+)?(?:as|in|into|to)\\s+)?(?:an?\\s+)?${phrase}(?:\\s+please)?$`,
  "u",
);
const simplification = new RegExp(
  "^(?:please\\s+)?(?:(?:simplify|shorten|trim|reduce|condense|streamline)\\s+(?<object>(?:this|the|that)\\s+[\\p{L}]+)\\b" +
    "|make\\s+(?<other>(?:this|the|that)\\s+[\\p{L}]+)\\s+(?:simpler|smaller|shorter|clearer))",
  "u",
);

function readRequest(instructions: string) {
  const clauses = instructions
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\b(?:instead of|rather than|not)\s+(?:(?:an?|the|this)\s+)?[\p{L}-]+/gu, " ")
    .split(/[.,;:!?\n]+/u)
    .map((clause) => clause.replace(/\s+/gu, " ").trim());
  for (const pattern of [conversion, creation, fragment])
    for (const clause of clauses) {
      const match = pattern.exec(clause);
      if (!match) continue;
      const before = clause.slice(0, match.index) + (match.groups!.object ?? "");
      if (/\b(?:don['’]?t|do not|never|without|avoid)\b/u.test(before)) continue;
      const name = match.groups!.head!;
      const wording = match.groups!.phrase!;
      const shape = structures.find(([, words]) => words.test(wording))?.[0];
      const [kind] = heads.find(([, words]) => new RegExp(`^(?:${words})$`, "u").test(name))!;
      // "An org chart" is a diagram, but "a bar chart" is not supported yet.
      const to = shape && /^charts?$/u.test(name) ? "diagram" : kind;
      const structure = to === "diagram" ? shape : undefined;
      const end = match.index + match[0].length;
      const verb = match.groups!.verb ?? "make";
      // "Make this a cycle" asks for a diagram. "Give a process for solving it" asks for text.
      const styleOnly = !!structure && !/diagram|chart/u.test(name);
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
        object: (match.groups!.object ?? "").trim(),
        /** "Change this to a cycle" can restyle a diagram that is already there. */
        styleOnly,
        adds: /^(?:add|insert|include)$/u.test(verb),
        explains: /^(?:explain|summari[sz]e)$/u.test(match.groups!.how ?? ""),
      } as const;
    }
  for (const clause of clauses) {
    const { object, other } = simplification.exec(clause)?.groups ?? {};
    if (object ?? other) return { simplify: true, object: (object ?? other)! } as const;
  }
  return undefined;
}

/** How a request refers to the slide's visual, if it does. */
function reference(object: string, kind: keyof typeof visualNames) {
  const names = heads
    .filter(([head]) => head === kind || (kind === "figure" && head === "unsupported"))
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
  const visual = slide.layout === "titleAndContent" ? slide.visual : undefined;
  if (action === "rewrite") return;
  if (selection === "visual" && !visual) refuse("This slide no longer has a visual.");
  const current = visual && visual.kind !== "figure" ? visual.kind : undefined;
  const restyle = visual?.kind === "diagram" ? visual.structure : undefined;

  function planned(): RefinePlan | undefined {
    switch (action) {
      case "to-table":
        return { from: selection, to: "table" };
      case "to-diagram":
        return { from: selection, to: "diagram", structure: diagramStructure };
      case "to-text":
        return { from: "visual", to: "text" };
      case "diagram-style":
        if (!restyle) refuse("Only a diagram has a process, hierarchy or cycle style.");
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
          `Refine can't make ${request.name.replace(/s$/u, "")}s yet. Ask for a table, a diagram or bullet points.`,
        );
      if (request.to === "text") return { from: "visual", to: "text" };
      if (request.adds && visual && from === "text")
        refuse(
          `A slide holds one visual, and this one already has ${visualNames[visual.kind]}. Select the visual to change it, or remove it first.`,
        );
      return { from, to: request.to, structure: request.structure };
    }
    if (!current)
      refuse(
        "This figure comes from your source, so Refine can't redraw it. Choose another figure from Visual, or ask for a table, a diagram or bullet points.",
      );
    return { from: "visual", to: current, structure: restyle, simplify: !!request };
  }

  const plan = planned();
  if (plan && slide.layout !== "titleAndContent")
    refuse("Only the Content layout can hold a visual. Change this slide's layout first.");
  return plan;
}
