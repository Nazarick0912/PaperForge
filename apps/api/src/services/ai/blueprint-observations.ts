import {
  parseMarkUnits,
  type ExamAnsweringPolicy,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "@paperforge/shared";
import {
  allocationValue,
  readAnsweringRule,
  readSignals,
  sectionKey,
  type AnsweringRule,
  type Signal,
} from "./blueprint-signals.js";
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
  /** Printed answering rules. One without a `rule` cannot be represented in the blueprint. */
  rules: { section?: string; rule?: AnsweringRule; signal: Signal }[];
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
export function observeStructuralEvidence(
  evidence: StructuralEvidence,
  events = readSignals(evidence.entries),
): Observations {
  const issues = [...evidence.issues];
  const totals: ObservedTotal[] = [];
  const numbers: Observations["numbers"] = new Map();
  const constraints: Observations["constraints"] = [];
  const rules: Observations["rules"] = [];
  const numberingGaps = new Map<string | undefined, Signal[]>();
  let started = false;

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
        started = false;
      }
      section = key;
    } else if (event.kind === "policy") {
      // Inside a multiple-choice question, "Select one" prompts for an option.
      if (started && /^(?:select|choose)\s+(?:one|1)$/i.test(text)) continue;
      const rule = readAnsweringRule(text);
      if (started && rule?.mode === "all") {
        // A plain compulsory instruction adds nothing. A page may also repeat the opening rule.
        if (
          rule.count === undefined ||
          rules.some(
            (prior) =>
              (prior.section === undefined || prior.section === section) &&
              prior.rule?.mode === "all" &&
              prior.rule.count === rule.count,
          )
        )
          continue;
      }
      rules.push({ section, rule: started ? undefined : rule, signal: event });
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
      if (event.kind === "label") started = true;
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
        event.kind === "label" && !/\([a-z]+\)/i.test(text)
          ? { page: event.page, allocations: [] }
          : undefined;
      const digits = text.match(/\d+/);
      if (!digits) continue;
      const n = Number(digits[0]);
      if (previous !== undefined && n > previous + 1)
        numberingGaps.set(section, [...(numberingGaps.get(section) ?? []), event]);
      const sequence = numbers.get(section) ?? [];
      if (n !== question || !/\([a-z]+\)/i.test(text)) sequence.push(n);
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
  for (const [first, ...more] of numberingGaps.values()) {
    const places = [first!, ...more].map(({ text }) => String(Number(text.match(/\d+/)![0])));
    issues.push(
      problem(
        evidence.documentId,
        first!,
        "Question numbering is incomplete or out of sequence." +
          (more.length
            ? ` Check the numbers before Questions ${new Intl.ListFormat("en").format(places)}.`
            : ""),
      ),
    );
  }
  return { issues, totals, numbers, constraints, rules, headings };
}

function enforceConstraints(
  candidate: ExamBlueprintCandidate,
  { constraints, rules, headings }: Observations,
  report: (issue: Issue) => void,
) {
  const documentId = candidate.structuralSourceReferences[0]!.documentId;
  for (const { section, signal } of [...constraints, ...rules.filter(({ rule }) => !rule)]) {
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

export const ANSWERING_RULE_MISMATCH =
  "Set the answering rule again. The one read for this section is not the printed one.";
export const ANSWERING_RULE_CONFLICT =
  "Set the answering rule. The paper says to answer all questions, but this section prints a different rule.";
export const QUESTION_COUNT_MISMATCH = "Printed question count differs from the recovered section.";

export function followsRule(
  rule: AnsweringRule,
  policy: ExamAnsweringPolicy,
  itemCount: number,
): boolean {
  if (rule.mode === "all") return policy.mode === "all";
  // "Answer four questions" is compulsory when exactly four were printed.
  return policy.mode === "all"
    ? itemCount === rule.requiredCount
    : policy.requiredCount === rule.requiredCount;
}

// Printed rules come from the source. An adapter may only apply them, never replace them.
function enforceRules(
  candidate: ExamBlueprintCandidate,
  { rules, headings }: Observations,
  report: (issue: Issue) => void,
) {
  const documentId = candidate.structuralSourceReferences[0]!.documentId;
  const ruled = new Set(rules.map((r) => r.section));
  const answerAll = rules.some(
    ({ section, rule }) => section === undefined && rule?.mode === "all",
  );
  for (const { section, rule, signal } of rules) {
    if (!rule) continue;
    const evidence = {
      sourceReference: { documentId, segmentId: signal.segmentId },
      ...(signal.excerpt ? { evidenceText: signal.excerpt } : {}),
    };
    // A paper-wide rule covers each section without its own.
    const named = candidate.sections.filter((part) => {
      const key = sectionKey(part.title);
      return section === undefined ? key === undefined || !ruled.has(key) : key === section;
    });
    const owners =
      named.length || section === undefined
        ? named
        : candidate.sections.filter((part) => !headings.has(sectionKey(part.title)));
    const shared = section === undefined && rule.mode === "choose" && owners.length > 1;
    for (const part of owners) {
      if (!part.answeringPolicy) continue;
      const conflict =
        answerAll &&
        section !== undefined &&
        !followsRule(rule, { mode: "all" }, part.items.length);
      if (!conflict && !shared && followsRule(rule, part.answeringPolicy, part.items.length))
        continue;
      delete part.answeringPolicy;
      delete part.instructions;
      report({
        code: "INVALID_CHOICE_RULE",
        severity: "blocking",
        targetId: part.id,
        message: conflict ? ANSWERING_RULE_CONFLICT : ANSWERING_RULE_MISMATCH,
        ...evidence,
      });
    }
    const printed = rule.mode === "all" ? rule.count : rule.offered;
    const counted = section === undefined ? candidate.sections : owners;
    const targetId = counted.length === 1 ? counted[0]!.id : candidate.id;
    if (
      printed !== undefined &&
      counted.length &&
      counted.reduce((sum, part) => sum + part.items.length, 0) !== printed &&
      !candidate.extractionIssues.some(
        (issue) =>
          issue.message === QUESTION_COUNT_MISMATCH &&
          issue.severity === "blocking" &&
          issue.targetId === targetId,
      )
    )
      report({
        code: "INVALID_CHOICE_RULE",
        severity: "blocking",
        targetId,
        message: QUESTION_COUNT_MISMATCH,
        ...evidence,
      });
  }
}

type Owner = { id: string; statedTotals?: StatedMarkTotal[] };
export function enforceObservations(
  candidate: ExamBlueprintCandidate,
  observations: Observations,
  report: (issue: Issue) => void,
  groupLabels?: ReadonlyMap<string, number>,
  strictTopLevelGroups = false,
  verifiedGroupTotals?: ReadonlyMap<string, readonly StatedMarkTotal[]>,
) {
  observations.issues.forEach(report);
  enforceConstraints(candidate, observations, report);
  enforceRules(candidate, observations, report);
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
  for (const { items } of candidate.sections)
    for (const item of items) {
      const printed = verifiedGroupTotals?.get(item.id);
      if (item.kind === "group" && printed && !expected.has(item)) expected.set(item, [...printed]);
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
            // The source often leaves the basis open. The marks still have to agree.
            !values?.some(
              (v) =>
                (v.basis === t.basis || v.basis === "unknown") &&
                v.marksHundredths === t.marksHundredths,
            ),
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
