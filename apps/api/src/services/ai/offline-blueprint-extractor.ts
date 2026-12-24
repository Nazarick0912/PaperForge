import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  ExamBlueprintCandidateSchema,
  parseMarkUnits,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateSection,
  type ExamBlueprintExtractionIssue,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import type { SourceContext } from "../source-context.js";
import {
  allocationValue,
  mergeRestatedCounts,
  readSignals,
  sectionKey,
  type Signal,
} from "./blueprint-signals.js";
import { validateBlueprintCandidate } from "./blueprint-validation.js";
import type { ExamBlueprintExtractor } from "./index.js";
import { checkGenerationCancellation } from "./operation.js";
import { prepareStructuralEvidence, type StructuralEvidence } from "./structural-evidence.js";

interface Node {
  id: string;
  label: string;
  signal: Signal;
  children: Node[];
  allocations: number[];
  invalid?: boolean;
}
type Section = Omit<ExamBlueprintCandidateSection, "items"> & {
  nodes: Node[];
  policyConflict?: boolean;
  expectedCount?: number;
};
const words = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];
const romans = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];

// The public candidate has no printed question identifiers. Keep the interpreter's
// associations private to the issued context and the exact section trees it produced.
const offlineGroups = new WeakMap<
  SourceContext,
  {
    sections: ExamBlueprintCandidate["sections"];
    labels: Map<string, number>;
  }
>();

export function offlineGroupLabels(context: SourceContext, candidate: ExamBlueprintCandidate) {
  const binding = offlineGroups.get(context);
  if (binding && isDeepStrictEqual(binding.sections, candidate.sections))
    return new Map(binding.labels);
}

function interpret(evidence: StructuralEvidence, allocate: () => string, signal?: AbortSignal) {
  const id = allocate();
  let title: string | undefined;
  const events = readSignals(evidence.entries);
  let paperRule: Signal | undefined;
  const registers: { event: Signal; owner?: string; local: Section }[] = [];
  // null indicates contradictory or unsupported ownership cues.
  let registerOwner: string | null | undefined;
  let registerSegment: string | undefined;
  const sections: Section[] = [];
  const issues: ExamBlueprintExtractionIssue[] = [];
  let current: Section | undefined;
  let stack: Node[] = [];
  let previousNumber = 0;
  const problem = (
    event: Signal,
    message: string,
    targetId: string,
    code: ExamBlueprintExtractionIssue["code"] = "UNREADABLE_STRUCTURE",
  ) => {
    issues.push({
      code,
      severity: "blocking",
      message,
      targetId,
      sourceReference: { documentId: evidence.documentId, segmentId: event.segmentId },
      ...(event.excerpt ? { evidenceText: event.excerpt } : {}),
    });
  };
  function section(title?: string) {
    const next: Section = { id: allocate(), title, nodes: [] };
    sections.push(next);
    current = next;
    if (paperRule) applyPolicy(next, paperRule);
    stack = [];
    return next;
  }

  function applyPolicy(part: Section, event: Signal) {
    const tokens = mergeRestatedCounts(event.text).toLowerCase().split(/\s+/);
    const counts = tokens
      .map((token) => (words.includes(token) ? words.indexOf(token) : Number(token)))
      .filter((n) => !Number.isNaN(n));
    const requiredCount = counts[0];
    const all = tokens.includes("all") || tokens.includes("both");
    const policy = all
      ? { mode: "all" as const }
      : requiredCount && Number.isSafeInteger(requiredCount) && requiredCount > 0
        ? { mode: "choose" as const, requiredCount }
        : undefined;
    if (part.policyConflict) return;
    if (
      !policy ||
      (part.answeringPolicy && JSON.stringify(part.answeringPolicy) !== JSON.stringify(policy))
    ) {
      part.policyConflict = true;
      delete part.answeringPolicy;
      delete part.instructions;
      problem(
        event,
        "Resolve contradictory or invalid section instructions.",
        part.id,
        "INVALID_CHOICE_RULE",
      );
      return;
    }
    part.answeringPolicy = policy;
    part.instructions = event.text;
    part.expectedCount = tokens.includes("both") ? 2 : all ? counts[0] : counts[1];
  }

  function label(part: Section, event: Signal, next?: Signal) {
    // Combined labels restate their ancestors. Relative labels attach only
    // to an active path, never to an earlier section or across an evidence gap.
    const number = event.text.match(/\d+/)?.[0];
    const letters = Array.from(event.text.matchAll(/\(([a-z]+)\)/gi), (m) => m[1]!.toLowerCase());
    let depth = 0;
    if (!number) {
      const first = letters[0]!;
      const parent = stack[1];
      const nextLetter = next?.text.match(/^\(([a-z]+)\)/i)?.[1]?.toLowerCase();
      const alphabetic = parent && first === String.fromCharCode(parent.label.charCodeAt(0) + 1);
      const indented = (event.indent ?? 0) > (parent?.signal.indent ?? 0);
      const continuesRoman = parent?.children.length && first === romans[parent.children.length];
      const startsRoman = first === "i" && (nextLetter === "ii" || indented);
      if (
        parent &&
        alphabetic &&
        first === "i" &&
        letters.length === 1 &&
        !startsRoman &&
        nextLetter !== "j"
      ) {
        problem(
          event,
          "Verify whether this label is an alphabetic sibling or a Roman child.",
          parent.id,
        );
        stack = [];
        return;
      }
      const roman =
        romans.includes(first) &&
        letters.length === 1 &&
        (first.length > 1 || continuesRoman || startsRoman || (parent && !alphabetic));
      depth = roman ? 2 : 1;
    }
    const path = number ? [String(Number(number)), ...letters] : letters;
    if (
      depth + path.length > 3 ||
      path.some((value, index) => depth + index === 2 && !romans.includes(value))
    ) {
      problem(
        event,
        "Review unsupported subquestion nesting.",
        stack.at(-1)?.id ?? part.id,
        "DEPTH_LIMIT_EXCEEDED",
      );
      stack = [];
      return;
    }
    if (depth > stack.length || (depth === 1 && letters[0]!.length > 1)) {
      problem(event, "Subquestion has no reliable parent.", part.id);
      stack = [];
      return;
    }
    for (const [index, key] of path.entries()) {
      const level = depth + index;
      const siblings = level === 0 ? part.nodes : stack[level - 1]!.children;
      const last = siblings.at(-1);
      if (last?.label === key && index < path.length - 1) {
        stack[level] = last;
        continue;
      }
      const duplicate = siblings.find((child) => child.label === key);
      if (duplicate) {
        stack = [];
        problem(event, "Duplicate question label. Check the original numbering.", duplicate.id);
        return;
      }
      const node: Node = {
        id: allocate(),
        label: key,
        signal: event,
        children: [],
        allocations: [],
      };
      const expected =
        level === 0
          ? String(previousNumber + 1)
          : level === 1
            ? String.fromCharCode(97 + siblings.length)
            : romans[siblings.length];
      // Forward gaps within a section are enforced independently from source signals.
      const restart = level === 0 && !siblings.length && key === "1";
      const forwardGap = level === 0 && siblings.length > 0 && Number(key) > previousNumber + 1;
      if (key !== expected && !restart && !forwardGap) {
        problem(event, "Question numbering is incomplete or out of sequence.", node.id);
      }
      if (level === 0) previousNumber = Number(key);
      siblings.push(node);
      stack.length = level;
      stack.push(node);
    }
  }

  function addAllocation(node: Node, event: Signal, raw: string) {
    const units = parseMarkUnits(raw);
    if (units === null) {
      node.invalid = true;
      problem(event, "The printed allocation is invalid.", node.id, "INVALID_MARKS");
    } else if (node.signal.kind !== "continuation" || node.allocations[0] !== units) {
      node.allocations.push(units);
      if (node.allocations.length > 1)
        problem(event, "Multiple allocations cannot be associated reliably.", node.id);
    }
  }

  // Collect every proposal before committing any row. An explicit section can
  // override physical proximity, but proximity alone cannot break a tie.
  function applyRegisters() {
    const proposals = new Map<Node, Signal[]>();
    for (const { event, owner, local } of registers) {
      const key = String(Number(event.text.match(/\d+/)![0]));
      const scope = owner ? sections.filter((part) => sectionKey(part.title) === owner) : sections;
      const slots = scope.flatMap((part) => part.nodes.filter((n) => n.label === key));
      if (
        !slots.length &&
        scope.length === 1 &&
        !scope[0]!.nodes.some((n) => n.signal.kind !== "row")
      ) {
        const node: Node = {
          id: allocate(),
          label: key,
          signal: event,
          children: [],
          allocations: [],
        };
        scope[0]!.nodes.push(node);
        slots.push(node);
      }
      if (slots.length !== 1 || (owner && scope.length !== 1)) {
        problem(event, "Verify register ownership and question numbering.", local.id);
        continue;
      }
      const node = slots[0]!;
      const rows = proposals.get(node) ?? [];
      rows.push(event);
      proposals.set(node, rows);
    }
    for (const [node, rows] of proposals) {
      const values = new Set(rows.map((r) => parseMarkUnits(r.marks!)));
      const value = values.values().next().value;
      const row = rows[0]!;
      if (values.size !== 1 || (node.allocations.length && node.allocations[0] !== value)) {
        problem(row, "Conflicting register marks. Review the original allocations.", node.id);
      } else if (!node.allocations.length) addAllocation(node, row, row.marks!);
    }
  }

  for (const [index, event] of events.entries()) {
    checkGenerationCancellation(signal);
    const text = event.text;
    if (
      (event.kind !== "row" && event.kind !== "register") ||
      (registerSegment && event.segmentId !== registerSegment)
    ) {
      registerOwner = undefined;
      registerSegment = undefined;
    }
    switch (event.kind) {
      case "gap":
        stack = [];
        break;
      case "title":
        title = text;
        break;
      case "section":
        if (sectionKey(current?.title) !== sectionKey(text)) section(text);
        break;
      case "unsupported":
        // Unsupported source clauses are mandatory observations for every adapter.
        break;
      case "policy":
        if (!current) paperRule = event;
        else if (!current.nodes.length) applyPolicy(current, event);
        break;
      case "uncertainNumber":
        if (current?.nodes.length || current?.answeringPolicy) {
          problem(event, "Review a numbered line without an identifiable allocation.", current.id);
          stack = [];
        }
        break;
      case "register": {
        const key = sectionKey(text);
        if (
          /\b(?:sections?|parts?|groups?|question)\b/i.test(text) &&
          (!key ||
            /\b(?:group|question|and|or)\b/i.test(text) ||
            (registerOwner !== undefined && key !== registerOwner) ||
            (text.match(/\b(?:section|part)\b/gi)?.length ?? 0) > 1)
        )
          registerOwner = null;
        else if (key) registerOwner = key;
        break;
      }
      case "row": {
        registerSegment = event.segmentId;
        const part = current ?? section();
        if (registerOwner === null) {
          problem(event, "Unresolved mark register scope.", part.id);
        } else registers.push({ event, owner: registerOwner, local: part });
        stack = [];
        break;
      }
      case "continuation": {
        const node = stack[0];
        if (
          !node ||
          node.label !== text.match(/\d+/)?.[0] ||
          node.signal.page === undefined ||
          event.page !== node.signal.page + 1 ||
          stack.length !== 1 ||
          /\([a-z]+\)/i.test(text)
        ) {
          problem(
            event,
            "Verify the section, question and pages of this continuation.",
            current?.id ?? id,
          );
          stack = [];
        } else node.signal = event;
        break;
      }
      case "label": {
        let next = index + 1;
        while (events[next]?.kind === "allocation") next++;
        label(
          current ?? section(),
          event,
          events[next]?.kind === "label" ? events[next] : undefined,
        );
        break;
      }
      case "allocation": {
        const node = stack.at(-1);
        if (!node)
          problem(event, "Allocation without a reliable question label.", current?.id ?? id);
        else addAllocation(node, event, allocationValue(text));
        break;
      }
      case "total":
        // Source observations own all explicitly scoped totals.
        break;
    }
  }
  applyRegisters();

  function item(node: Node): unknown {
    const marks = node.allocations[0];
    if (node.children.length) {
      const statedTotals = node.allocations.map((marksHundredths) => ({
        marksHundredths,
        basis: "required",
      }));
      return {
        id: node.id,
        kind: "group",
        children: node.children.map(item),
        ...(statedTotals.length ? { statedTotals } : {}),
      };
    }
    if (!marks && !node.invalid)
      problem(node.signal, "No reliable leaf mark was found.", node.id, "MISSING_MARKS");
    return {
      id: node.id,
      kind: "question",
      ...(!node.invalid && node.allocations.length === 1 ? { marksHundredths: marks } : {}),
    };
  }

  const candidate = ExamBlueprintCandidateSchema.safeParse({
    id,
    ...(title ? { title } : {}),
    structuralSourceReferences: [{ documentId: evidence.documentId }],
    sections: sections.map(({ nodes, policyConflict: _conflict, expectedCount, ...part }) => {
      if (expectedCount !== undefined && expectedCount !== nodes.length)
        issues.push({
          code: "INVALID_CHOICE_RULE",
          severity: "blocking",
          targetId: part.id,
          message: "Printed question count differs from the recovered section.",
        });
      return { ...part, items: nodes.map(item) };
    }),
    extractionIssues: issues,
  });
  if (!candidate.success)
    throw new ServiceError("INVALID_OUTPUT", "Invalid extracted blueprint structure.");
  const labels = new Map<string, number>();
  for (const part of sections)
    for (const node of part.nodes)
      if (node.children.length) labels.set(node.id, Number(node.label));
  return { candidate: candidate.data, labels };
}

export function createOfflineBlueprintExtractor(
  allocateId: () => string = randomUUID,
): ExamBlueprintExtractor {
  return {
    async extractBlueprintCandidate(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const evidence = prepareStructuralEvidence(input?.structuralSources);
      const { candidate, labels } = interpret(evidence, allocateId, signal);
      checkGenerationCancellation(signal);
      const result = validateBlueprintCandidate(candidate, evidence, undefined, () => labels);
      if (labels.size)
        offlineGroups.set(input.structuralSources, {
          sections: structuredClone(result.sections),
          labels,
        });
      return result;
    },
  };
}
