import {
  parseMarkUnits,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { allocationValue, readSignals, sectionKey, type Signal } from "./blueprint-signals.js";
import type { StructuralEvidence } from "./structural-evidence.js";

type Issue = ExamBlueprintExtractionIssue;
export interface ObservedTotal {
  signal: Signal;
  value: StatedMarkTotal;
  scope: "paper" | "section" | "group" | "unresolved";
  section?: string;
  question?: number;
}
export interface Observations {
  issues: Issue[];
  totals: ObservedTotal[];
  numbers: Map<string | undefined, number[]>;
  constraints: { section?: string; signal: Signal }[];
  headings: Set<string | undefined>;
}

function problem(documentId: string, event: Signal, message: string): Issue {
  return {
    code: "UNREADABLE_STRUCTURE",
    severity: "blocking",
    message,
    sourceReference: { documentId, segmentId: event.segmentId },
    ...(event.excerpt ? { evidenceText: event.excerpt } : {}),
  };
}

// Keep only an open top-level question until its first child. A combined label
// must restate the same number. Never infer a parent total from descendant marks.
function startsChildren(text: string, question: number | undefined) {
  const child = text.match(/^(?:(?:question|q)?\s*\.?\s*(\d+)\s*)?\([a-z]\)/i);
  return child && (child[1] === undefined || Number(child[1]) === question);
}

// These observations are derived without adapter IDs, leaf estimates or issues.
export function observeStructuralEvidence(evidence: StructuralEvidence): Observations {
  const issues = [...evidence.issues];
  const totals: ObservedTotal[] = [];
  const numbers: Observations["numbers"] = new Map();
  const constraints: Observations["constraints"] = [];
  const events = readSignals(evidence.entries);
  const registerOnly = !events.some((e) => e.kind === "label" && /\d/.test(e.text));
  const headings = new Set(
    events.filter((e) => e.kind === "section").map((e) => sectionKey(e.text)),
  );
  let section: string | undefined;
  let question: number | undefined;
  let previous: number | undefined;
  let parent: { page?: number; allocations: Signal[] } | undefined;
  for (const event of events) {
    const { text } = event;
    if (event.kind === "section") {
      const key = sectionKey(text);
      if (key !== section) {
        parent = undefined;
        question = undefined;
        previous = undefined;
      }
      section = key;
    } else if (event.kind === "gap") {
      question = undefined;
      parent = undefined;
    } else if (event.kind === "unsupported") {
      constraints.push({ section, signal: event });
    } else if (event.kind === "continuation") {
      if (
        parent?.page !== undefined &&
        event.page === parent.page + 1 &&
        Number(text.match(/\d+/)?.[0]) === question &&
        !text.includes("(")
      ) {
        parent.page = event.page;
      } else {
        parent = undefined;
        question = undefined;
      }
    } else if (event.kind === "uncertainNumber" || (event.kind === "row" && !registerOnly)) {
      parent = undefined;
    } else if (event.kind === "label" || (registerOnly && event.kind === "row")) {
      if (parent && startsChildren(text, question)) {
        for (const signal of parent.allocations) {
          const units = parseMarkUnits(allocationValue(signal.text));
          if (units)
            totals.push({
              signal,
              section,
              question,
              scope: "group",
              value: { basis: "required", marksHundredths: units },
            });
        }
      }
      parent =
        event.kind === "label" && !text.includes("(")
          ? { page: event.page, allocations: [] }
          : undefined;
      const digits = text.match(/\d+/);
      if (!digits) continue;
      const n = Number(digits[0]);
      if (previous !== undefined && n > previous + 1)
        issues.push(
          problem(
            evidence.documentId,
            event,
            "Question numbering is incomplete or out of sequence.",
          ),
        );
      const sequence = numbers.get(section) ?? [];
      if (n !== question || !text.includes("(")) sequence.push(n);
      numbers.set(section, sequence);
      question = n;
      previous = n;
    } else if (event.kind === "allocation") {
      parent?.allocations.push(event);
    } else if (event.kind === "total") {
      const units = parseMarkUnits(text.match(/[+-]?\d+(?:\.\d+)?(?=\s*(?:marks?)?$)/i)?.[0] ?? "");
      if (!units) {
        issues.push({
          ...problem(evidence.documentId, event, "Invalid printed total."),
          code: "INVALID_MARKS",
        });
        continue;
      }
      const offered = /\boffered\b/i.test(text);
      const required = /\brequired\b/i.test(text);
      const owner = sectionKey(text);
      const group = /\b(?:group|question|q\d*)\b/i.test(text);
      const named = text.match(/\b(?:question|q)\s*(\d+)/i);
      const part = /\b(?:section|part)\b/i.test(text);
      const paper = /\b(?:paper|exam|examination)\b/i.test(text);
      let scope: ObservedTotal["scope"] = "paper";
      if ((paper && (part || group)) || (offered && required) || (part && group))
        scope = "unresolved";
      else if (group) scope = "group";
      else if (part || (!paper && section && !numbers.has(section))) scope = "section";
      else if (!paper && !offered && !required && headings.size > 1) scope = "unresolved";
      totals.push({
        signal: event,
        scope,
        section: owner ?? section,
        question: named ? Number(named[1]) : question,
        value: {
          marksHundredths: units,
          basis: offered ? "offered" : required ? "required" : "unknown",
        },
      });
    }
  }
  return { issues, totals, numbers, constraints, headings };
}

function enforceConstraints(
  candidate: ExamBlueprintCandidate,
  { constraints, headings }: Observations,
  report: (issue: Issue) => void,
) {
  const documentId = candidate.structuralSourceReferences[0]!.documentId;
  for (const { section, signal } of constraints) {
    const parts = candidate.sections.filter(
      (part) => section === undefined || sectionKey(part.title) === section,
    );
    // If the named owner disappeared, leave other identified sections intact.
    // A substitute without a known designation cannot establish a valid rule.
    const affected = parts.length
      ? parts
      : candidate.sections.filter((part) => !headings.has(sectionKey(part.title)));
    for (const part of affected) {
      delete part.answeringPolicy;
      delete part.instructions;
    }
    const targetId = parts.length === 1 ? parts[0]!.id : candidate.id;
    for (const span of signal.fragments ?? [signal]) {
      report({
        code: "UNSUPPORTED_OPTIONAL_PATTERN",
        severity: "blocking",
        targetId,
        message: "Review an unsupported optional answering arrangement.",
        sourceReference: { documentId, segmentId: span.segmentId },
        ...(span.excerpt ? { evidenceText: span.excerpt } : {}),
      });
    }
  }
}

type Owner = { id: string; statedTotals?: StatedMarkTotal[] };
export function enforceObservations(
  candidate: ExamBlueprintCandidate,
  observations: Observations,
  report: (issue: Issue) => void,
  groupLabels?: ReadonlyMap<string, number>,
  strictTopLevelGroups = false,
) {
  observations.issues.forEach(report);
  enforceConstraints(candidate, observations, report);
  const documentId = candidate.structuralSourceReferences[0]!.documentId;
  const expected = new Map<Owner, StatedMarkTotal[]>();
  for (const total of observations.totals) {
    const { scope, section, question, signal, value } = total;
    const matches = candidate.sections.filter((s) => sectionKey(s.title) === section);
    const part = matches.length === 1 ? matches[0] : undefined;
    let owner: Owner | undefined;
    if (scope === "paper") owner = candidate;
    if (scope === "section" && (section || candidate.sections.length === 1)) owner = part;
    if (scope === "group" && part && question !== undefined) {
      const sequence = observations.numbers.get(section) ?? [];
      // An adapter cannot establish group identity through position or arithmetic.
      // Without an intact interpreter binding only a one-question section is unique.
      const onlyQuestion =
        sequence.length === 1 && sequence[0] === question && part.items.length === 1;
      if (sequence.filter((n) => n === question).length === 1) {
        const item = part.items.find(
          (item) =>
            item.kind === "group" &&
            (groupLabels ? groupLabels.get(item.id) === question : onlyQuestion),
        );
        if (item?.kind === "group") owner = item;
      }
    }
    if (!owner) {
      report({
        ...problem(documentId, signal, "Verify the owner or basis of this printed total."),
        targetId: part?.id ?? candidate.id,
      });
      continue;
    }
    const values = expected.get(owner) ?? [];
    values.push(value);
    expected.set(owner, values);
  }
  // Paper and section statements come from the source. Flag competing adapter
  // statements, including transfers to an owner that has no such printed total.
  if (observations.totals.length) {
    const checked: Owner[] = [candidate, ...candidate.sections];
    if (
      (!groupLabels || strictTopLevelGroups) &&
      observations.totals.some((t) => t.scope === "group")
    ) {
      // Remove unverified transfers, including duplicate statements on another
      // group. A trusted tree can also contain separately printed subgroup marks.
      for (const section of candidate.sections)
        for (const item of section.items) {
          if (item.kind !== "group") continue;
          checked.push(item);
          if (!groupLabels) {
            for (const child of item.children) if (child.kind === "group") checked.push(child);
          }
        }
    }
    for (const owner of checked) {
      const values = expected.get(owner);
      if (
        owner.statedTotals?.some(
          (t) =>
            !values?.some((v) => v.basis === t.basis && v.marksHundredths === t.marksHundredths),
        )
      ) {
        report({
          code: "UNREADABLE_STRUCTURE",
          severity: "blocking",
          targetId: owner.id,
          message: "Verify a proposed total inconsistent with the source observations.",
        });
      }
      if (values) owner.statedTotals = values;
      else delete owner.statedTotals;
    }
  }
  // Groups may additionally carry a parent allocation preceding their children.
  for (const [owner, values] of expected) {
    for (const value of values) {
      if (
        !owner.statedTotals?.some(
          (t) => t.basis === value.basis && t.marksHundredths === value.marksHundredths,
        )
      )
        (owner.statedTotals ??= []).push(value);
    }
  }
}
