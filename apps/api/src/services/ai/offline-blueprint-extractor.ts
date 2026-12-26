import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  ExamBlueprintCandidateSchema,
  parseMarkUnits,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateSection,
  type ExamBlueprintExtractionIssue,
  type SourceTable,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import type { SourceContext } from "../source-context.js";
import { observeStructuralEvidence } from "./blueprint-observations.js";
import {
  allocationValue,
  readAnsweringRule,
  readSignals,
  sectionKey,
  type Signal,
} from "./blueprint-signals.js";
import {
  validateBlueprintCandidate,
  type BlueprintValidationTrustContext,
  type MandatorySupplementalDependency,
} from "./blueprint-validation.js";
import { getActiveBlueprintExtractionSupplementalOverride } from "./gemini-blueprint.js";
import type { ExamBlueprintExtractor } from "./index.js";
import { checkGenerationCancellation } from "./operation.js";
import {
  prepareStructuralEvidence,
  prepareSupplementalStructuralEvidence,
  supplementalEntryMatchesExcerpt,
  type StructuralEntry,
  type StructuralEvidence,
  type SupplementalStructuralEntry,
} from "./structural-evidence.js";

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
};
const romans = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];

const offlineExtractors = new WeakSet<ExamBlueprintExtractor>();

export function isOfflineBlueprintExtractor(extractor: ExamBlueprintExtractor): boolean {
  return offlineExtractors.has(extractor);
}

// The public candidate has no printed question identifiers. Keep the interpreter's
// associations private to the issued context and the exact section trees it produced.
const offlineGroups = new WeakMap<
  SourceContext,
  {
    sections: ExamBlueprintCandidate["sections"];
    labels: Map<string, number>;
    supplementalEntries?: Map<string, SupplementalStructuralEntry>;
    mandatorySupplementalDependencies?: MandatorySupplementalDependency[];
  }
>();

export function offlineGroupLabels(context: SourceContext, candidate: ExamBlueprintCandidate) {
  const binding = offlineGroups.get(context);
  if (binding && isDeepStrictEqual(binding.sections, candidate.sections))
    return new Map(binding.labels);
}

export function resolveOfflineValidationTrust(
  context: SourceContext,
  candidate: ExamBlueprintCandidate,
): BlueprintValidationTrustContext | undefined {
  const binding = offlineGroups.get(context);
  if (!binding) return undefined;
  const intact = isDeepStrictEqual(binding.sections, candidate.sections);
  const trust: BlueprintValidationTrustContext = {
    ...(intact && binding.labels.size ? { groupLabels: new Map(binding.labels) } : {}),
    strictTopLevelGroups: false,
    ...(binding.supplementalEntries
      ? { supplementalEntries: new Map(binding.supplementalEntries) }
      : {}),
    ...(binding.mandatorySupplementalDependencies?.length
      ? {
          mandatorySupplementalDependencies: binding.mandatorySupplementalDependencies.map(
            (dep) => ({
              ...dep,
            }),
          ),
        }
      : {}),
  };
  return trust.groupLabels || trust.supplementalEntries || trust.mandatorySupplementalDependencies
    ? trust
    : undefined;
}

const MARKS_COLUMN_HEADER =
  /^[[(]?(?:marks?(?:\(s\))?|markah|marks?\s+allocated|mark\s+allocation)[\])]?$/i;

const SUBPART_LINE = /^(?:(?:(?:question|q)\s*\.?\s*)?\d{1,6}[.)]?\s*)?\([a-z]{1,5}\)/i;
const NUMBERED_LINE = /^(?:(?:question|q)\s*\.?\s*\d{1,6}\b|\d{1,6}[.)](?=\s|$))/i;
const QUESTION_LABEL_CELL =
  /^(?:(?:question|q)\s*\.?\s*)?\d{1,6}[.)]?(?:\s*\([a-z]{1,5}\))*$|^(?:\([a-z]{1,5}\)\s*)+$/i;
const SUBPART_LABEL_CELL = /^(?:\([a-z]{1,5}\)\s*)+$/i;

interface MultilineCell {
  column: number;
  text: string;
  lines: string[];
  subparts: number;
  numbers: number;
}

/**
 * Picks the multiline cell whose lines pair with the printed marks. Question markers win over
 * plain text, so a "Topic" column never displaces the prompts. Returns nothing when the cell that
 * holds the markers does not line up with the marks.
 */
function selectPromptCell(
  cells: readonly { column: number; text: string; rawText: string }[],
  markLineCount: number,
): MultilineCell | undefined {
  const [best] = cells
    .filter((cell) => cell.rawText.includes("\n"))
    .map(({ column, text, rawText }) => {
      const lines = rawText.split(/\r?\n/).map((line) => line.trim());
      return {
        column,
        text,
        lines,
        subparts: lines.filter((line) => SUBPART_LINE.test(line)).length,
        numbers: lines.filter((line) => NUMBERED_LINE.test(line)).length,
      };
    })
    .filter(
      ({ lines, subparts, numbers }) => lines.length === markLineCount || subparts + numbers > 0,
    )
    .sort(
      (a, b) =>
        b.subparts - a.subparts ||
        b.numbers - a.numbers ||
        (a.subparts + a.numbers > 0 ? 0 : b.text.length - a.text.length),
    );
  return best?.lines.length === markLineCount ? best : undefined;
}

function tableToStructuralText(table: SourceTable): string {
  const marksColumns = new Set<number>();
  const rowsByNumber = new Map<number, typeof table.cells>();
  for (const cell of table.cells) {
    if (
      cell.role === "header" &&
      cell.content.state === "text" &&
      MARKS_COLUMN_HEADER.test(cell.content.text.trim())
    ) {
      marksColumns.add(cell.column);
    }
    const existing = rowsByNumber.get(cell.row);
    if (existing) existing.push(cell);
    else rowsByNumber.set(cell.row, [cell]);
  }

  const lines: string[] = [];
  const sortedRows = [...rowsByNumber.entries()].sort((a, b) => a[0] - b[0]);
  for (const [, rowCells] of sortedRows) {
    const ordered = [...rowCells].sort((a, b) => a.column - b.column);
    const textCells = ordered
      .filter((cell) => cell.content.state === "text" && cell.content.text.trim().length > 0)
      .map((cell) => ({
        column: cell.column,
        role: cell.role,
        rawText: cell.content.state === "text" ? cell.content.text : "",
        text: cell.content.state === "text" ? cell.content.text.trim() : "",
      }));
    if (textCells.length === 0) continue;
    const isPureHeader =
      textCells.every((cell) => cell.role === "header") &&
      !textCells.some((cell) => /\b(?:q|question)\s*\d|\d+[.)]|\([a-z]\)|\d/i.test(cell.text));
    if (isPureHeader) continue;

    const formatCell = (cell: (typeof textCells)[number]): string => {
      if (marksColumns.has(cell.column) && /^\d+(?:\.\d+)?$/.test(cell.text)) {
        return `[${cell.text} marks]`;
      }
      return cell.text;
    };

    const hasMultiline = textCells.some((cell) => cell.rawText.includes("\n"));
    if (!hasMultiline) {
      lines.push(textCells.map(formatCell).join(" "));
      continue;
    }

    const markCell = textCells.find((cell) => marksColumns.has(cell.column));
    const nonMarkCells = textCells.filter((cell) => cell !== markCell);
    const markLines = markCell
      ? markCell.rawText.split(/\r?\n/).map((line) => {
          const trimmed = line.trim();
          return /^\d+(?:\.\d+)?$/.test(trimmed) ? `[${trimmed} marks]` : trimmed;
        })
      : [];
    const primary = markCell && selectPromptCell(nonMarkCells, markLines.length);

    if (primary) {
      const primaryLines = primary.lines;
      const labelCells: string[] = [];
      const metadata: string[] = [];
      nonMarkCells
        .filter((cell) => cell.column < primary.column)
        .forEach((cell, index) => {
          const text = cell.text.replace(/\s+/g, " ");
          const isLabel = (index === 0 ? QUESTION_LABEL_CELL : SUBPART_LABEL_CELL).test(text);
          const isRule =
            /^(?:answer|attempt|choose|select)\s/i.test(text) && readAnsweringRule(text);
          (isLabel || isRule ? labelCells : metadata).push(text);
        });
      let emittedFirst = false;
      for (let i = 0; i < primaryLines.length; i += 1) {
        const mainLine = primaryLines[i]!;
        const markLine = markLines[i] ?? "";
        if (!mainLine && !markLine) continue;
        // A label only counts at the start of a line or right after another label, so other
        // columns follow the prompt. The bar keeps their text from reading as structure.
        const parts = [
          ...(!emittedFirst ? labelCells : []),
          ...(mainLine ? [mainLine] : []),
          ...(!emittedFirst ? metadata.map((text) => `| ${text}`) : []),
          ...(markLine ? [markLine] : []),
        ];
        emittedFirst = true;
        lines.push(parts.join(" "));
      }
    } else {
      for (const cell of nonMarkCells) {
        for (const subLine of cell.rawText.split(/\r?\n/)) {
          const trimmed = subLine.trim();
          if (trimmed) lines.push(trimmed);
        }
      }
      for (const ml of markLines) {
        if (ml) lines.push(ml);
      }
    }
  }
  return lines.join("\n");
}

function interpret(
  evidence: StructuralEvidence,
  allocate: () => string,
  signal?: AbortSignal,
  supplementalMap?: ReadonlyMap<string, SupplementalStructuralEntry>,
) {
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
  const sectionsBySegmentId = new Map<string, Set<string>>();
  const trailingInferredSections = new Set<string>();
  let current: Section | undefined;
  let stack: Node[] = [];
  let previousNumber = 0;
  const recordSegmentSection = (segmentId: string, sectionId: string) => {
    const key = segmentId.toLowerCase();
    const existing = sectionsBySegmentId.get(key);
    if (existing) existing.add(sectionId);
    else sectionsBySegmentId.set(key, new Set([sectionId]));
  };
  const problem = (
    event: Signal,
    message: string,
    targetId: string,
    code: ExamBlueprintExtractionIssue["code"] = "UNREADABLE_STRUCTURE",
    resolution?: ExamBlueprintExtractionIssue["resolution"],
  ) => {
    const supp = supplementalMap?.get(event.segmentId.toLowerCase());
    const validExcerpt =
      event.excerpt && (!supp || supplementalEntryMatchesExcerpt(supp, event.excerpt))
        ? event.excerpt
        : undefined;
    issues.push({
      code,
      severity: "blocking",
      message,
      targetId,
      ...(resolution ? { resolution } : {}),
      sourceReference: { documentId: evidence.documentId, segmentId: event.segmentId },
      ...(validExcerpt ? { evidenceText: validExcerpt } : {}),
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
    const rule = readAnsweringRule(event.text);
    const policy =
      rule?.mode === "choose"
        ? { mode: rule.mode, requiredCount: rule.requiredCount }
        : rule && { mode: rule.mode };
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
      if (level === 0 && event.trailingInferred && !trailingInferredSections.has(part.id)) {
        trailingInferredSections.add(part.id);
        problem(
          event,
          "Unmarked numbered lines at the end of this section were treated as questions. Confirm they are real questions rather than instructions or notes.",
          part.id,
          "UNREADABLE_STRUCTURE",
        );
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
        // Source observations also check each rule's count, and rules printed inside a question.
        if (!current) paperRule = event;
        else if (!current.nodes.length) applyPolicy(current, event);
        break;
      case "uncertainNumber":
        if (current && (current.nodes.length || current.answeringPolicy || event.unread)) {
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
    if (event.kind !== "gap" && current) {
      recordSegmentSection(event.segmentId, current.id);
    }
  }
  applyRegisters();

  const flaggedTargets = new Set(issues.map((issue) => issue.targetId));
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
      problem(
        node.signal,
        "No reliable leaf mark was found.",
        node.id,
        "MISSING_MARKS",
        flaggedTargets.has(node.id) ? undefined : "enter-mark",
      );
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
    sections: sections.map(({ nodes, policyConflict: _conflict, ...part }) => ({
      ...part,
      items: nodes.map(item),
    })),
    extractionIssues: issues,
  });
  if (!candidate.success)
    throw new ServiceError("INVALID_OUTPUT", "Invalid extracted blueprint structure.");
  const labels = new Map<string, number>();
  for (const part of sections)
    for (const node of part.nodes)
      if (node.children.length) labels.set(node.id, Number(node.label));
  return { candidate: candidate.data, labels, sectionsBySegmentId };
}

export function createOfflineBlueprintExtractor(
  allocateId: () => string = randomUUID,
): ExamBlueprintExtractor {
  const extractor: ExamBlueprintExtractor = {
    async extractBlueprintCandidate(input, options) {
      const signal = options?.signal;
      checkGenerationCancellation(signal);
      const evidence = prepareStructuralEvidence(input?.structuralSources);
      const allowSupplemental =
        getActiveBlueprintExtractionSupplementalOverride(input?.structuralSources) !== false;
      const allSupplemental = allowSupplemental
        ? prepareSupplementalStructuralEvidence(input?.structuralSources)
        : [];
      const usableSupplemental = allSupplemental.filter(
        (entry) =>
          (entry.kind === "structured-table" &&
            entry.origin === "native" &&
            entry.provenance.kind === "docx") ||
          (entry.kind === "recovered-text" && evidence.entries.length === 0),
      );

      let workingEvidence = evidence;
      let supplementalEntries: Map<string, SupplementalStructuralEntry> | undefined;
      let mandatorySupplementalDependencies: MandatorySupplementalDependency[] | undefined;

      if (usableSupplemental.length > 0) {
        supplementalEntries = new Map(
          usableSupplemental.map((entry) => [entry.segmentId.toLowerCase(), entry]),
        );
        const synthesized: StructuralEntry[] = [];
        for (const supp of usableSupplemental) {
          const text =
            supp.kind === "recovered-text" ? supp.recoveredText : tableToStructuralText(supp.table);
          if (!text.trim()) continue;
          synthesized.push({
            position: supp.position,
            breakBefore: supp.breakBefore,
            segment: { id: supp.segmentId, text },
          });
        }
        if (synthesized.length > 0) {
          const mergedEntries = [...evidence.entries, ...synthesized].sort(
            (a, b) => a.position - b.position,
          );
          workingEvidence = {
            ...evidence,
            entries: mergedEntries,
          };
        }
      }

      const { candidate, labels, sectionsBySegmentId } = interpret(
        workingEvidence,
        allocateId,
        signal,
        supplementalEntries,
      );
      checkGenerationCancellation(signal);

      if (supplementalEntries && workingEvidence !== evidence) {
        const resolvePrecedingSectionId = (position: number): string | undefined => {
          for (let i = workingEvidence.entries.length - 1; i >= 0; i -= 1) {
            const entry = workingEvidence.entries[i]!;
            if (entry.position >= position) continue;
            const touched = sectionsBySegmentId.get(entry.segment.id.toLowerCase());
            if (touched && touched.size > 0) {
              return [...touched].at(-1);
            }
          }
          return undefined;
        };

        mandatorySupplementalDependencies = [];
        for (const supp of usableSupplemental) {
          const touched = sectionsBySegmentId.get(supp.segmentId.toLowerCase());
          if (touched && touched.size > 0) {
            for (const sectionId of touched) {
              mandatorySupplementalDependencies.push({
                targetId: sectionId,
                segmentId: supp.segmentId,
              });
            }
          } else {
            mandatorySupplementalDependencies.push({
              targetId: resolvePrecedingSectionId(supp.position) ?? candidate.id,
              segmentId: supp.segmentId,
            });
          }
        }
      }

      const observations =
        workingEvidence === evidence ? undefined : observeStructuralEvidence(workingEvidence);

      const result = validateBlueprintCandidate(candidate, evidence, observations, () => ({
        ...(labels.size ? { groupLabels: labels } : {}),
        strictTopLevelGroups: false,
        ...(supplementalEntries ? { supplementalEntries } : {}),
        ...(mandatorySupplementalDependencies?.length ? { mandatorySupplementalDependencies } : {}),
      }));
      if (labels.size || supplementalEntries) {
        offlineGroups.set(input.structuralSources, {
          sections: structuredClone(result.sections),
          labels,
          ...(supplementalEntries ? { supplementalEntries } : {}),
          ...(mandatorySupplementalDependencies ? { mandatorySupplementalDependencies } : {}),
        });
      }
      return result;
    },
  };
  offlineExtractors.add(extractor);
  return extractor;
}
