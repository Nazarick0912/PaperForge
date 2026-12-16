import {
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  calculateExamBlueprintMarks,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import { enforceObservations, observeStructuralEvidence } from "./blueprint-observations.js";
import { checkGenerationOutputSize } from "./operation.js";
import {
  supplementalEntryMatchesExcerpt,
  type StructuralEvidence,
  type SupplementalStructuralEntry,
} from "./structural-evidence.js";

export const MAX_BLUEPRINT_CANDIDATE_BYTES = 256 * 1024;
type Issue = ExamBlueprintExtractionIssue;

export interface BlueprintValidationTrustContext {
  readonly groupLabels?: ReadonlyMap<string, number>;
  readonly strictTopLevelGroups?: boolean;
  readonly supplementalEntries?: ReadonlyMap<string, SupplementalStructuralEntry>;
}

function invalid(): never {
  throw new ServiceError(
    "INVALID_OUTPUT",
    "The blueprint candidate failed structural or evidence validation.",
  );
}

// Candidate-only observations are removed solely for a transient arithmetic check.
function slot(item: ExamBlueprintCandidateItem): unknown {
  if (item.kind === "question") return item;
  return { kind: item.kind, id: item.id, children: item.children.map(slot) };
}

function reconcile(candidate: ExamBlueprintCandidate, report: (issue: Issue) => void) {
  const provisional = ExamBlueprintSchema.safeParse({
    id: candidate.id,
    title: candidate.title,
    structuralSourceReferences: candidate.structuralSourceReferences,
    sections: candidate.sections.map(({ statedTotals: _printed, items, ...section }) => ({
      ...section,
      items: items.map(slot),
    })),
  });
  const canonical = provisional.success ? calculateExamBlueprintMarks(provisional.data) : undefined;
  const known = new Set(
    candidate.extractionIssues
      .filter((i) => i.severity === "blocking")
      .map((i) => i.targetId + "." + i.code),
  );
  function block(targetId: string, code: Issue["code"], message: string) {
    report({ targetId, code, message, severity: "blocking" });
  }
  function compare(
    owner: { id: string; statedTotals?: StatedMarkTotal[] },
    code: Issue["code"],
    offered?: bigint,
    required?: bigint,
  ) {
    const printed = owner.statedTotals ?? [];
    const seen = new Map<string, bigint>();
    for (const total of printed) {
      const value = BigInt(total.marksHundredths);
      if (total.basis === "unknown") {
        if (
          offered !== undefined &&
          required !== undefined &&
          value !== offered &&
          value !== required
        ) {
          block(owner.id, code, "The printed total matches neither offered nor required marks.");
        } else
          report({
            targetId: owner.id,
            code: "OTHER_EXTRACTION_ISSUE",
            severity: "warning",
            message: "Verify the basis of the printed total.",
          });
      } else {
        const expected = total.basis === "offered" ? offered : required;
        if (
          (expected !== undefined && value !== expected) ||
          (seen.has(total.basis) && seen.get(total.basis) !== value)
        ) {
          block(
            owner.id,
            code,
            "Printed totals disagree with the recovered structure or each other.",
          );
        }
        seen.set(total.basis, value);
      }
    }
    if (offered !== undefined && offered > BigInt(Number.MAX_SAFE_INTEGER))
      block(owner.id, "INVALID_MARKS", "Aggregate marks exceed the supported range.");
  }
  function sum(values: (bigint | undefined)[]) {
    if (!values.length || values.includes(undefined)) return undefined;
    return values.reduce<bigint>((a, b) => a + b!, 0n);
  }
  function marks(item: ExamBlueprintCandidateItem): bigint | undefined {
    if (item.kind === "question") {
      if (item.marksHundredths !== undefined) return BigInt(item.marksHundredths);
      if (!known.has(item.id + ".INVALID_MARKS") && !known.has(item.id + ".MISSING_MARKS"))
        block(item.id, "MISSING_MARKS", "Confirm this leaf's marks.");
      return;
    }
    if (!item.children.length) block(item.id, "EMPTY_GROUP", "No children recovered.");
    const value = sum(item.children.map(marks));
    compare(item, "GROUP_TOTAL_MISMATCH", value, value);
    return value;
  }
  if (!candidate.sections.length)
    block(candidate.id, "UNREADABLE_STRUCTURE", "No examination structure was recognized.");
  const offered: (bigint | undefined)[] = [];
  const required: (bigint | undefined)[] = [];
  for (const section of candidate.sections) {
    if (!section.items.length) block(section.id, "EMPTY_SECTION", "No questions recovered.");
    const items = section.items.map(marks);
    const value = sum(items);
    offered.push(value);
    const policy = section.answeringPolicy;
    let needed: bigint | undefined;
    if (!policy) {
      if (
        !known.has(section.id + ".INVALID_CHOICE_RULE") &&
        !known.has(section.id + ".UNSUPPORTED_OPTIONAL_PATTERN")
      )
        block(section.id, "UNREADABLE_STRUCTURE", "Confirm the answering policy.");
    } else if (policy.mode === "all") needed = value;
    else {
      const unequal = new Set(items.filter((n) => n !== undefined)).size > 1;
      if (unequal)
        block(section.id, "UNEQUAL_OPTIONAL_MARKS", "Optional questions have unequal marks.");
      if (policy.requiredCount >= items.length)
        block(section.id, "INVALID_CHOICE_RULE", "Invalid number of required alternatives.");
      else if (!unequal && value !== undefined) needed = BigInt(policy.requiredCount) * items[0]!;
    }
    compare(section, "SECTION_TOTAL_MISMATCH", value, needed);
    required.push(needed);
  }
  compare(
    candidate,
    "TOTAL_MISMATCH",
    canonical ? BigInt(canonical.offeredMarksHundredths) : sum(offered),
    canonical ? BigInt(canonical.requiredMarksHundredths) : sum(required),
  );
}

export function validateBlueprintCandidate(
  output: unknown,
  evidence: StructuralEvidence,
  observations = observeStructuralEvidence(evidence),
  trustResolver?: (
    candidate: ExamBlueprintCandidate,
  ) => ReadonlyMap<string, number> | BlueprintValidationTrustContext | undefined,
): ExamBlueprintCandidate {
  try {
    checkGenerationOutputSize(output, MAX_BLUEPRINT_CANDIDATE_BYTES, "The extracted candidate");
  } catch {
    return invalid();
  }
  const parsed = ExamBlueprintCandidateSchema.safeParse(output);
  if (!parsed.success) return invalid();
  const candidate = parsed.data;
  const resolvedTrust = trustResolver?.(candidate);
  const trust: BlueprintValidationTrustContext =
    resolvedTrust !== undefined && resolvedTrust instanceof Map
      ? { groupLabels: resolvedTrust as ReadonlyMap<string, number> }
      : ((resolvedTrust as BlueprintValidationTrustContext | undefined) ?? {});
  const [root] = candidate.structuralSourceReferences;
  const documentId = evidence.documentId.toLowerCase();
  if (
    candidate.structuralSourceReferences.length !== 1 ||
    root?.documentId.toLowerCase() !== documentId ||
    root.segmentId !== undefined
  )
    return invalid();
  const admitted = new Map(
    evidence.entries.map((entry) => [entry.segment.id.toLowerCase(), entry]),
  );
  const supplemental = trust.supplementalEntries;
  for (const issue of candidate.extractionIssues) {
    const ref = issue.sourceReference;
    if (ref && ref.documentId.toLowerCase() !== documentId) return invalid();
    const segKey = ref?.segmentId?.toLowerCase();
    const entry = segKey ? admitted.get(segKey) : undefined;
    const suppEntry = !entry && segKey ? supplemental?.get(segKey) : undefined;
    if (ref?.segmentId && !entry && !suppEntry) return invalid();
    const excerpt = issue.evidenceText;
    if (excerpt !== undefined) {
      if (entry) {
        const matchesNative = entry.rows
          ? (entry.evidence?.kind === "table" &&
              (entry.evidence.table.caption?.includes(excerpt) ?? false)) ||
            entry.rows.some((row) => row.label.includes(excerpt) || row.marks.includes(excerpt))
          : entry.segment.text.includes(excerpt);
        if (!matchesNative) return invalid();
      } else if (suppEntry) {
        if (!supplementalEntryMatchesExcerpt(suppEntry, excerpt)) return invalid();
      } else {
        return invalid();
      }
    }
  }
  // Adapters cannot remove source limitations or omit arithmetic checks.
  const issueKey = ({ code, message, targetId, sourceReference, evidenceText }: Issue) =>
    JSON.stringify([code, message, targetId, sourceReference, evidenceText]);
  const seen = new Map(candidate.extractionIssues.map((issue) => [issueKey(issue), issue]));
  function report(issue: Issue) {
    const key = issueKey(issue);
    const existing = seen.get(key);
    if (!existing) {
      candidate.extractionIssues.push(issue);
      seen.set(key, issue);
    } else if (issue.severity === "blocking") existing.severity = "blocking";
  }
  enforceObservations(
    candidate,
    observations,
    report,
    trust.groupLabels,
    trust.strictTopLevelGroups ?? false,
  );
  reconcile(candidate, report);
  checkGenerationOutputSize(candidate, MAX_BLUEPRINT_CANDIDATE_BYTES, "The extracted candidate");
  const result = ExamBlueprintCandidateSchema.safeParse(candidate);
  if (!result.success) return invalid();
  return result.data;
}
