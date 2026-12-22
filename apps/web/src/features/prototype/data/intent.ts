import type { Citation, Source } from "../types";

export type Mode = "harder" | "easier" | "reworded" | "different";
export const labels = {
  harder: "Made harder",
  easier: "Made easier",
  reworded: "Reworded",
  different: "New question",
  add: "Part added",
  remove: "Part removed",
  shorter: "Shortened",
  example: "Example added",
  working: "Working requested",
  numbers: "Numbers changed",
  topic: "Topic changed",
  unknown: "",
};
const filler =
  /^(a|an|on|of|the|for|in|to|and|or|please|about|it|more|this|with|question|part|topic|instead|using|use|include|add|give|ask|make|students|their|them|that|from|change|by|can|you|some|one|me|version|as|into|another|new|extra|different|than|original|subquestion|also|should|could|would|want|like)$/;
export function words(value: string) {
  return (
    value
      .toLowerCase()
      .replace(/\bna\+?[\s/\u2013-]*k\+?\b/g, "sodium potassium")
      .replace(/\bped\b/g, "price elasticity")
      .replace(/\bmatrices\b/g, "matrix")
      .replace(/\bvertices\b/g, "vertex")
      .replace(/\bsodium[ -]potassium[ -]atpase\b/g, "sodium potassium pump")
      .replace(/[’']s\b/g, "")
      .match(/[a-z0-9]+/g) ?? []
  )
    .filter((t) => !filler.test(t))
    .map((t) => t.replace(/ies$/, "y").replace(/([^sui])s$/, "$1"));
}
export function matches(topic: string, ...content: string[]) {
  const candidate = new Set(words(content.join(" ")));
  if (candidate.has("depth") && candidate.has("search")) candidate.add("dfs");
  if (candidate.has("breadth") && candidate.has("search")) candidate.add("bfs");
  if (candidate.has("spanning") && candidate.has("tree")) candidate.add("mst");
  if (candidate.has("binary") && candidate.has("tree")) candidate.add("bst");
  return words(topic).every((w) => candidate.has(w));
}
const pastTopics: Record<string, string> = {
  "Nested loops": "Operation counts",
  "Binary search trees": "Search trees",
  "Tree height": "Search trees",
  "Kruskal’s algorithm": "Network design",
  "Prim’s algorithm": "Network design",
  "Breadth-first search": "Algorithm selection",
  "Shortest paths": "Algorithm selection",
};
export function cites(
  section: Source["sections"][number],
  row: { topic: string },
  citation?: Citation,
) {
  return (
    section.id === citation?.sourceId + "-p" + citation?.page ||
    (section.id.startsWith("past-p") && section.heading === pastTopics[row.topic])
  );
}
