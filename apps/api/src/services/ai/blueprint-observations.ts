import {
  parseMarkUnits,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { allocationValue, readSignals, sectionKey, type Signal } from "./blueprint-signals.js";
import type { StructuralEvidence } from "./structural-evidence.js";

type Issue = ExamBlueprintExtractionIssue;
interface ObservedTotal {
  signal: Signal;
  value: StatedMarkTotal;
  scope: "paper" | "section" | "group" | "unresolved";
  section?: string;
  question?: number;
}
interface Observations {
  issues: Issue[];
  totals: ObservedTotal[];
  numbers: Map<string | undefined, number[]>;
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

// Observe only top-level numbering and explicitly printed totals. Never depend on
// adapter-owned IDs, inferred leaf marks or the adapter's list of issues.
export function observeStructuralEvidence(evidence: StructuralEvidence): Observations {
  const issues = [...evidence.issues];
  const totals: ObservedTotal[] = [];
  const numbers: Observations["numbers"] = new Map();
  const events = Array.from(readSignals(evidence.entries));
  const registerOnly = !events.some((e) => e.kind === "label" && /\d/.test(e.text));
  const headings = new Set(
    events.filter((e) => e.kind === "section").map((e) => sectionKey(e.text)),
  );
  let section: string | undefined;
  let question: number | undefined;
  let previous: number | undefined;
  for (const [index, event] of events.entries()) {
    const { text } = event;
    if (event.kind === "section") {
      const key = sectionKey(text);
      if (key !== section) {
        question = undefined;
        previous = undefined;
      }
      section = key;
    } else if (event.kind === "gap") {
      question = undefined;
    } else if (event.kind === "label" || (registerOnly && event.kind === "row")) {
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
      // A top-level allocation immediately followed by its relative children
      // is a printed parent total. No reconstruction of the subtree is needed.
      const prior = events[index - 1];
      const next = events[index + 1];
      if (
        prior?.kind === "label" &&
        !prior.text.includes("(") &&
        next?.kind === "label" &&
        /^\([a-z]\)/i.test(next.text)
      ) {
        const units = parseMarkUnits(allocationValue(text));
        if (units)
          totals.push({
            signal: event,
            section,
            question,
            scope: "group",
            value: { basis: "required", marksHundredths: units },
          });
      }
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
  return { issues, totals, numbers };
}

type Owner = { id: string; statedTotals?: StatedMarkTotal[] };
export function enforceObservations(
  candidate: ExamBlueprintCandidate,
  observations: Observations,
  report: (issue: Issue) => void,
) {
  observations.issues.forEach(report);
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
      const index = sequence.indexOf(question);
      const item = part.items[index];
      if (
        sequence.length === part.items.length &&
        index === sequence.lastIndexOf(question) &&
        item?.kind === "group"
      )
        owner = item;
    }
    if (!owner) {
      report(problem(documentId, signal, "Verify the owner or basis of this printed total."));
      continue;
    }
    const values = expected.get(owner) ?? [];
    values.push(value);
    expected.set(owner, values);
  }
  // Paper and section statements come from the source. Flag competing adapter
  // statements, including transfers to an owner that has no such printed total.
  if (observations.totals.length) {
    for (const owner of [candidate, ...candidate.sections]) {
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
