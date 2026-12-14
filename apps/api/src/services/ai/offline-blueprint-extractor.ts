import { randomUUID } from "node:crypto";
import {
  ExamBlueprintCandidateSchema,
  parseMarkUnits,
  type ExamBlueprintCandidateSection,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import { readSignals, type Signal } from "./blueprint-signals.js";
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
  statedTotals?: StatedMarkTotal[];
  invalid?: boolean;
  table?: boolean;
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

function interpret(evidence: StructuralEvidence, allocate: () => string, signal?: AbortSignal) {
  const id = allocate();
  let title: string | undefined;
  const root: { statedTotals?: StatedMarkTotal[] } = {};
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
    stack = [];
    return next;
  }

  function applyPolicy(part: Section, event: Signal) {
    const tokens = event.text.toLowerCase().split(/\s+/);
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

  function label(part: Section, event: Signal) {
    // Combined labels restate their ancestors. Relative labels attach only
    // to an active path, never to an earlier section or across an evidence gap.
    const number = event.text.match(/\d+/)?.[0];
    const letters = Array.from(event.text.matchAll(/\(([a-z]+)\)/gi), (m) => m[1]!.toLowerCase());
    let depth = 0;
    if (!number) {
      const first = letters[0]!;
      const roman =
        romans.includes(first) &&
        (first.length > 1 || (stack.length >= 2 && stack[1]?.label !== "h"));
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
        if (event.kind === "row" && !duplicate.table) {
          duplicate.table = true;
          addAllocation(duplicate, event, event.marks!, true);
        } else if (duplicate.table && event.kind !== "row" && level === 0) {
          stack = [duplicate];
          duplicate.table = false;
          continue;
        } else
          problem(event, "Duplicate question label. Check the original numbering.", duplicate.id);
        return;
      }
      const node: Node = {
        id: allocate(),
        label: key,
        signal: event,
        children: [],
        allocations: [],
        table: event.kind === "row",
      };
      const expected =
        level === 0
          ? String(previousNumber + 1)
          : level === 1
            ? String.fromCharCode(97 + siblings.length)
            : romans[siblings.length];
      if (key !== expected && !(level === 0 && !siblings.length && key === "1")) {
        problem(event, "Question numbering is incomplete or out of sequence.", node.id);
      }
      if (level === 0) previousNumber = Number(key);
      siblings.push(node);
      stack.length = level;
      stack.push(node);
      if (event.kind === "row") addAllocation(node, event, event.marks!, true);
    }
  }

  function addAllocation(node: Node, event: Signal, raw: string, table = false) {
    const units = parseMarkUnits(raw);
    if (units === null) {
      node.invalid = true;
      problem(event, "The printed allocation is invalid.", node.id, "INVALID_MARKS");
    } else if (
      node.allocations.length &&
      (table || node.signal.kind === "row") &&
      node.allocations[0] === units
    ) {
      return;
    } else {
      node.allocations.push(units);
      if (node.allocations.length > 1)
        problem(event, "Multiple allocations cannot be associated reliably.", node.id);
    }
  }

  for (const event of readSignals(evidence.entries)) {
    checkGenerationCancellation(signal);
    const text = event.text;
    switch (event.kind) {
      case "gap":
        stack = [];
        break;
      case "title":
        title = text;
        break;
      case "section":
        if (current?.title?.toLowerCase() !== text.toLowerCase()) section(text);
        break;
      case "policy":
        applyPolicy(current ?? section(), event);
        break;
      case "uncertainNumber":
        if (current?.nodes.length || current?.answeringPolicy) {
          problem(event, "Review a numbered line without an identifiable allocation.", current.id);
          stack = [];
        }
        break;
      case "unsupported": {
        const part = current ?? section();
        part.policyConflict = true;
        delete part.answeringPolicy;
        delete part.instructions;
        problem(
          event,
          "Review an unsupported optional answering arrangement.",
          part.id,
          "UNSUPPORTED_OPTIONAL_PATTERN",
        );
        break;
      }
      case "row":
      case "label":
        label(current ?? section(), event);
        break;
      case "allocation": {
        const node = stack.at(-1);
        if (!node)
          problem(event, "Allocation without a reliable question label.", current?.id ?? id);
        else addAllocation(node, event, text.replace(/^[[(]|\s*marks?|[\])]$/gi, "").trim());
        break;
      }
      case "total": {
        const units = parseMarkUnits(
          text.match(/[+-]?\d+(?:\.\d+)?(?=\s*(?:marks?)?$)/i)?.[0] ?? "",
        );
        const group = /\b(?:group|question|q)\b/i.test(text) ? stack[0] : undefined;
        const namedQuestion = text.match(/\bfor\s+(?:question|q)\s*(\d+)/i);
        if (namedQuestion && namedQuestion[1] !== group?.label) {
          problem(event, "Verify the question associated with this total.", current?.id ?? id);
          break;
        }
        const part =
          /\b(?:part|section)\b/i.test(text) ||
          (!current?.nodes.length && !/\b(?:paper|exam|examination)\b/i.test(text))
            ? current
            : undefined;
        const owner = group ?? part ?? root;
        if (!units)
          problem(event, "Invalid printed total.", group?.id ?? part?.id ?? id, "INVALID_MARKS");
        else
          (owner.statedTotals ??= []).push({
            marksHundredths: units,
            basis: /offered/i.test(text)
              ? "offered"
              : /required/i.test(text)
                ? "required"
                : "unknown",
          });
        break;
      }
    }
  }

  function item(node: Node): unknown {
    const marks = node.allocations[0];
    if (node.children.length) {
      const statedTotals = [
        ...(node.statedTotals ?? []),
        ...node.allocations.map((marksHundredths) => ({ marksHundredths, basis: "required" })),
      ];
      return {
        id: node.id,
        kind: "group",
        children: node.children.map(item),
        ...(statedTotals.length ? { statedTotals } : {}),
      };
    }
    if (node.statedTotals)
      problem(node.signal, "Question total has no recoverable group.", node.id);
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
    ...root,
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
  return candidate.data;
}

export function createOfflineBlueprintExtractor(
  allocateId: () => string = randomUUID,
): ExamBlueprintExtractor {
  return {
    async extractBlueprintCandidate(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const evidence = prepareStructuralEvidence(input?.structuralSources);
      const candidate = interpret(evidence, allocateId, signal);
      checkGenerationCancellation(signal);
      return validateBlueprintCandidate(candidate, evidence);
    },
  };
}
