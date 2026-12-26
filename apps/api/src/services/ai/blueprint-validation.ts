import { isDeepStrictEqual } from "node:util";
import {
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  calculateExamBlueprintMarks,
  type ExamBlueprintCandidate,
  type ExamBlueprintCandidateItem,
  type ExamBlueprintCandidateSection,
  type ExamBlueprintCandidateSubItem,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import { enforceObservations, observeStructuralEvidence } from "./blueprint-observations.js";
import { checkGenerationOutputSize } from "./operation.js";
import {
  omissionIssues,
  supplementalEntryMatchesExcerpt,
  type StructuralEntry,
  type StructuralEvidence,
  type SupplementalStructuralEntry,
} from "./structural-evidence.js";

export const MAX_BLUEPRINT_CANDIDATE_BYTES = 256 * 1024;
type Issue = ExamBlueprintExtractionIssue;
export const UNUSED_SCAN =
  "Some scanned text or tables are not used in this plan. Check them for missing questions, marks or instructions.";

export interface MandatorySupplementalDependency {
  readonly targetId: string;
  readonly segmentId: string;
  readonly evidenceText?: string;
}

export interface VerifiedSourceAnchor {
  readonly segmentId: string;
  readonly evidenceText?: string;
}

export interface VerifiedTotalAnchor extends VerifiedSourceAnchor {
  readonly ownerId: string;
  readonly marksHundredths: number;
  readonly basis: StatedMarkTotal["basis"];
}

export interface BlueprintValidationTrustContext {
  readonly groupLabels?: ReadonlyMap<string, number>;
  readonly groupTotals?: ReadonlyMap<string, readonly StatedMarkTotal[]>;
  readonly strictTopLevelGroups?: boolean;
  readonly sectionsMutated?: boolean;
  readonly rootStatedTotalsMutated?: boolean;
  readonly supplementalEntries?: ReadonlyMap<string, SupplementalStructuralEntry>;
  readonly mandatorySupplementalDependencies?: readonly MandatorySupplementalDependency[];
  readonly mandatoryBlockingIssues?: readonly ExamBlueprintExtractionIssue[];
  readonly verifiedTotalAnchors?: readonly VerifiedTotalAnchor[];
  readonly verifiedEntityAnchorsById?: ReadonlyMap<string, VerifiedSourceAnchor>;
  readonly verifiedEntitySnapshotsById?: ReadonlyMap<string, unknown>;
}

function nativeEntryMatchesExcerpt(entry: StructuralEntry, excerpt: string): boolean {
  return entry.rows
    ? (entry.evidence?.kind === "table" &&
        (entry.evidence.table.caption?.includes(excerpt) ?? false)) ||
        entry.rows.some((row) => row.label.includes(excerpt) || row.marks.includes(excerpt))
    : entry.segment.text.includes(excerpt);
}

/** Collects every owned entity in a candidate keyed by lowercase UUID. */
export function collectCandidateEntitiesById(
  candidate: ExamBlueprintCandidate,
): Map<string, unknown> {
  const entities = new Map<string, unknown>();
  const { extractionIssues: _ignoredIssues, ...structuralRoot } = candidate;
  entities.set(candidate.id.toLowerCase(), structuralRoot);
  for (const section of candidate.sections) {
    entities.set(section.id.toLowerCase(), section);
    for (const item of section.items) {
      entities.set(item.id.toLowerCase(), item);
      if (item.kind === "group") {
        for (const child of item.children) {
          entities.set(child.id.toLowerCase(), child);
          if (child.kind === "group") {
            for (const leaf of child.children) {
              entities.set(leaf.id.toLowerCase(), leaf);
            }
          }
        }
      }
    }
  }
  return entities;
}

/**
 * Raises one review finding per target that relied on AI-read text or a complex table. The first
 * quoted passage leads and the finding carries a reference to every other passage it covers.
 */
export function supplementalReviewIssues(
  documentId: string,
  dependencies: readonly MandatorySupplementalDependency[],
  resolveTarget: (targetId: string) => { targetId: string; intact: boolean } = (targetId) => ({
    targetId,
    intact: true,
  }),
): Issue[] {
  const groups = new Map<
    string,
    { targetId: string; intact: boolean; segments: Map<string, MandatorySupplementalDependency> }
  >();
  for (const dependency of dependencies) {
    const { targetId, intact } = resolveTarget(dependency.targetId);
    const key = `${targetId.toLowerCase()}::${intact}`;
    const group = groups.get(key) ?? { targetId, intact, segments: new Map() };
    const segment = dependency.segmentId.toLowerCase();
    const known = group.segments.get(segment);
    if (!known || (known.evidenceText === undefined && dependency.evidenceText !== undefined))
      group.segments.set(segment, dependency);
    groups.set(key, group);
  }
  return Array.from(groups.values(), ({ targetId, intact, segments }) => {
    const passages = [...segments.values()];
    const lead = passages.find(({ evidenceText }) => evidenceText !== undefined) ?? passages[0]!;
    const others = passages.filter((passage) => passage !== lead);
    return {
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      targetId,
      message: intact
        ? "Verify structure derived from AI-recovered or complex table evidence."
        : "Verify structure derived from AI-recovered or complex table evidence after post-extraction structural modification.",
      sourceReference: { documentId, segmentId: lead.segmentId },
      ...(others.length
        ? {
            additionalSourceReferences: others.map(({ segmentId }) => ({ documentId, segmentId })),
          }
        : {}),
      ...(lead.evidenceText !== undefined ? { evidenceText: lead.evidenceText } : {}),
    };
  });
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
  const blockingIssues = candidate.extractionIssues.filter(
    (issue) => issue.severity === "blocking",
  );
  const known = new Set(blockingIssues.map((issue) => issue.targetId + "." + issue.code));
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
  function marks(item: ExamBlueprintCandidateItem, covered = false): bigint | undefined {
    if (item.kind === "question") {
      if (item.marksHundredths !== undefined) return BigInt(item.marksHundredths);
      if (
        !covered &&
        !known.has(item.id + ".INVALID_MARKS") &&
        !known.has(item.id + ".MISSING_MARKS")
      ) {
        report({
          targetId: item.id,
          code: "MISSING_MARKS",
          message: "Confirm this leaf's marks.",
          severity: "blocking",
          resolution: "enter-mark",
        });
      }
      return;
    }
    if (!item.children.length) block(item.id, "EMPTY_GROUP", "No children recovered.");
    const groupReport = covered || known.has(item.id + ".MISSING_MARKS");
    const value = sum(item.children.map((child) => marks(child, groupReport)));
    compare(item, "GROUP_TOTAL_MISMATCH", value, value);
    return value;
  }
  if (!candidate.sections.length)
    block(candidate.id, "UNREADABLE_STRUCTURE", "No examination structure was recognized.");
  const offered: (bigint | undefined)[] = [];
  const required: (bigint | undefined)[] = [];
  for (const section of candidate.sections) {
    if (!section.items.length) block(section.id, "EMPTY_SECTION", "No questions recovered.");
    const items = section.items.map((item) => marks(item));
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
    for (const { documentId: otherId, segmentId } of issue.additionalSourceReferences ?? []) {
      const other = segmentId?.toLowerCase();
      if (otherId.toLowerCase() !== documentId || !other) return invalid();
      if (!admitted.has(other) && !supplemental?.has(other)) return invalid();
    }
    const segKey = ref?.segmentId?.toLowerCase();
    const entry = segKey ? admitted.get(segKey) : undefined;
    const suppEntry = !entry && segKey ? supplemental?.get(segKey) : undefined;
    if (ref?.segmentId && !entry && !suppEntry) return invalid();
    const excerpt = issue.evidenceText;
    if (excerpt !== undefined) {
      if (entry) {
        if (!nativeEntryMatchesExcerpt(entry, excerpt)) return invalid();
      } else if (suppEntry) {
        if (!supplementalEntryMatchesExcerpt(suppEntry, excerpt)) return invalid();
      } else {
        return invalid();
      }
    }
  }
  // Adapters cannot remove source limitations or omit arithmetic checks.
  const issueKey = ({
    code,
    message,
    targetId,
    sourceReference,
    additionalSourceReferences,
    evidenceText,
  }: Issue) =>
    JSON.stringify([
      code,
      message,
      targetId?.toLowerCase(),
      sourceReference
        ? {
            documentId: sourceReference.documentId.toLowerCase(),
            ...(sourceReference.segmentId !== undefined
              ? { segmentId: sourceReference.segmentId.toLowerCase() }
              : {}),
          }
        : undefined,
      evidenceText,
      additionalSourceReferences?.map(({ segmentId }) => segmentId?.toLowerCase()),
    ]);
  const seen = new Map(candidate.extractionIssues.map((issue) => [issueKey(issue), issue]));
  function report(issue: Issue) {
    const key = issueKey(issue);
    const existing = seen.get(key);
    if (!existing) {
      candidate.extractionIssues.push(issue);
      seen.set(key, issue);
    } else if (issue.severity === "blocking") existing.severity = "blocking";
  }

  function isAuthorizedAnchor(segmentId: string | undefined, excerpt: string | undefined): boolean {
    if (segmentId === undefined) return excerpt === undefined;
    const segKey = segmentId.toLowerCase();
    const entry = admitted.get(segKey);
    const suppEntry = !entry ? supplemental?.get(segKey) : undefined;
    if (!entry && !suppEntry) return false;
    if (excerpt === undefined) return true;
    return entry
      ? nativeEntryMatchesExcerpt(entry, excerpt)
      : supplementalEntryMatchesExcerpt(suppEntry!, excerpt);
  }

  // Capture detached entity map prior to stripping post-conversion totals so target-intact checks
  // reflect the exact wrapper-returned tree.
  const currentEntities = structuredClone(collectCandidateEntitiesById(candidate));
  const verifiedSnapshots = trust.verifiedEntitySnapshotsById;

  function pickGroundAnchor(
    entityId: string,
    totals?: readonly StatedMarkTotal[],
    fallbackEntityId?: string,
  ): { sourceReference: { documentId: string; segmentId?: string }; evidenceText?: string } {
    if (totals && totals.length > 0 && trust.verifiedTotalAnchors) {
      const entityKey = entityId.toLowerCase();
      for (const total of totals) {
        const candidates = trust.verifiedTotalAnchors.filter(
          (anchor) =>
            anchor.marksHundredths === total.marksHundredths &&
            anchor.basis === total.basis &&
            isAuthorizedAnchor(anchor.segmentId, anchor.evidenceText),
        );
        const match =
          candidates.find((anchor) => anchor.ownerId.toLowerCase() === entityKey) ??
          candidates.find((anchor) => {
            const owner = currentEntities.get(anchor.ownerId.toLowerCase()) as
              { statedTotals?: StatedMarkTotal[] } | undefined;
            return !owner?.statedTotals?.some(
              (existing) =>
                existing.marksHundredths === total.marksHundredths &&
                existing.basis === total.basis,
            );
          }) ??
          candidates[0];
        if (match) {
          return {
            sourceReference: { documentId: evidence.documentId, segmentId: match.segmentId },
            ...(match.evidenceText !== undefined ? { evidenceText: match.evidenceText } : {}),
          };
        }
      }
    }
    for (const candidateId of [entityId, fallbackEntityId]) {
      if (candidateId === undefined) continue;
      const anchor = trust.verifiedEntityAnchorsById?.get(candidateId.toLowerCase());
      if (anchor && isAuthorizedAnchor(anchor.segmentId, anchor.evidenceText)) {
        return {
          sourceReference: { documentId: evidence.documentId, segmentId: anchor.segmentId },
          ...(anchor.evidenceText !== undefined ? { evidenceText: anchor.evidenceText } : {}),
        };
      }
    }
    const firstNativeSegmentId = evidence.entries[0]?.segment.id;
    return {
      sourceReference:
        firstNativeSegmentId !== undefined
          ? { documentId: evidence.documentId, segmentId: firstNativeSegmentId }
          : { documentId: evidence.documentId },
    };
  }

  // Enforce post-conversion structural and total integrity whenever an adapter wrapper altered
  // canonical root totals or `sections` (PF062A-05 / PF062A-06 / PF-06.2A-R3). Runs before
  // `enforceObservations` so authoritatively observed paper/section/unique-group totals can still
  // be restored while unverified totals and mutated subgroups are never accepted without a printed
  // top-level total.
  if (trust.rootStatedTotalsMutated) {
    const removedRootTotals = candidate.statedTotals;
    delete candidate.statedTotals;
    report({
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      targetId: candidate.id,
      message:
        "Verify paper-level stated totals removed after post-conversion structural modification.",
      ...pickGroundAnchor(candidate.id, removedRootTotals),
    });
  }

  if (trust.sectionsMutated) {
    let flaggedSectionMutation = false;
    for (const section of candidate.sections) {
      const expectedSection = verifiedSnapshots?.get(section.id.toLowerCase()) as
        ExamBlueprintCandidateSection | undefined;
      if (
        section.statedTotals &&
        section.statedTotals.length > 0 &&
        (!isDeepStrictEqual(expectedSection?.statedTotals, section.statedTotals) ||
          expectedSection?.title !== section.title)
      ) {
        const removedSectionTotals = section.statedTotals;
        delete section.statedTotals;
        flaggedSectionMutation = true;
        report({
          code: "UNREADABLE_STRUCTURE",
          severity: "blocking",
          targetId: section.id,
          message:
            "Verify section stated totals removed after post-conversion structural modification.",
          ...pickGroundAnchor(section.id, removedSectionTotals),
        });
      }

      for (const item of section.items) {
        if (item.kind !== "group") continue;
        const expectedItem = verifiedSnapshots?.get(item.id.toLowerCase()) as
          ExamBlueprintCandidateItem | undefined;
        const itemIntact = expectedItem !== undefined && isDeepStrictEqual(expectedItem, item);

        if (item.statedTotals && item.statedTotals.length > 0) {
          const removedItemTotals = item.statedTotals;
          delete item.statedTotals;
          flaggedSectionMutation = true;
          report({
            code: "UNREADABLE_STRUCTURE",
            severity: "blocking",
            targetId: item.id,
            message:
              "Verify a group printed total removed after post-conversion structural modification.",
            ...pickGroundAnchor(item.id, removedItemTotals, section.id),
          });
        } else if (!itemIntact && expectedItem?.kind !== "group") {
          flaggedSectionMutation = true;
          report({
            code: "UNREADABLE_STRUCTURE",
            severity: "blocking",
            targetId: item.id,
            message: "Verify group structure introduced or modified after the paper was read.",
            ...pickGroundAnchor(item.id, undefined, section.id),
          });
        }

        for (const child of item.children) {
          if (child.kind !== "group") continue;
          const expectedChild = verifiedSnapshots?.get(child.id.toLowerCase()) as
            ExamBlueprintCandidateSubItem | undefined;
          const childIntact =
            expectedChild !== undefined && isDeepStrictEqual(expectedChild, child);
          const strippedSubTotals =
            child.statedTotals && child.statedTotals.length > 0 ? child.statedTotals : undefined;

          if (strippedSubTotals) {
            delete child.statedTotals;
            flaggedSectionMutation = true;
            report({
              code: "UNREADABLE_STRUCTURE",
              severity: "blocking",
              targetId: child.id,
              message:
                "Verify a subgroup printed total removed after post-conversion structural modification.",
              ...pickGroundAnchor(child.id, strippedSubTotals, item.id),
            });
          }

          if (!childIntact) {
            const expectedChildrenChanged =
              expectedChild?.kind !== "group" ||
              !isDeepStrictEqual(expectedChild.children, child.children);
            const expectedTotalsRemoved =
              expectedChild?.kind === "group" &&
              expectedChild.statedTotals !== undefined &&
              !strippedSubTotals;
            if (expectedChildrenChanged || expectedTotalsRemoved) {
              flaggedSectionMutation = true;
              report({
                code: "UNREADABLE_STRUCTURE",
                severity: "blocking",
                targetId: child.id,
                message: expectedChildrenChanged
                  ? "Verify subgroup structure introduced or modified after the paper was read."
                  : "Verify subgroup printed total removed or modified after the paper was read.",
                ...pickGroundAnchor(
                  child.id,
                  expectedChild?.kind === "group" ? expectedChild.statedTotals : undefined,
                  item.id,
                ),
              });
            }
          }
        }
      }
    }

    if (!flaggedSectionMutation) {
      report({
        code: "UNREADABLE_STRUCTURE",
        severity: "blocking",
        targetId: candidate.id,
        message: "Verify examination structure modified after the paper was read.",
        ...pickGroundAnchor(candidate.id),
      });
    }
  }

  // Evidence the adapter was given was not excluded. Ask about the passages it did not use, since
  // a question on one of them would otherwise be missing without a trace.
  const excluded = new Set(omissionIssues(evidence.documentId, evidence.omissions).map(issueKey));
  const unread = omissionIssues(
    evidence.documentId,
    evidence.omissions.filter(({ segmentId }) => !supplemental?.has(segmentId.toLowerCase())),
  );
  const used = new Set(
    trust.mandatorySupplementalDependencies?.map(({ segmentId }) => segmentId.toLowerCase()),
  );
  const [unused, ...others] = evidence.omissions
    .filter(({ segmentId }) => {
      const key = segmentId.toLowerCase();
      return supplemental?.has(key) && !used.has(key);
    })
    .map(({ segmentId }) => ({ documentId: evidence.documentId, segmentId }));
  if (unused)
    unread.push({
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      message: UNUSED_SCAN,
      sourceReference: unused,
      ...(others.length ? { additionalSourceReferences: others } : {}),
    });
  enforceObservations(
    candidate,
    {
      ...observations,
      issues: [...observations.issues.filter((issue) => !excluded.has(issueKey(issue))), ...unread],
    },
    report,
    trust.groupLabels,
    trust.strictTopLevelGroups ?? false,
    trust.groupTotals,
  );

  // Independently restore mandatory conversion-time blocking findings (association, subgroup
  // structure, printed-total ownership, choice-rule, and blocking uncertainties) so deletion,
  // downgrade, or generic replacement cannot suppress required review (PF062A-05 / PF062A-06 / R3).
  if (trust.mandatoryBlockingIssues && trust.mandatoryBlockingIssues.length > 0) {
    for (const mandatory of trust.mandatoryBlockingIssues) {
      const ref = mandatory.sourceReference;
      const refAuthorized =
        ref !== undefined &&
        ref.documentId.toLowerCase() === documentId &&
        isAuthorizedAnchor(ref.segmentId, mandatory.evidenceText);
      const sourceFields = refAuthorized
        ? {
            sourceReference: {
              documentId: evidence.documentId,
              ...(ref.segmentId !== undefined ? { segmentId: ref.segmentId } : {}),
            },
            ...(mandatory.evidenceText !== undefined
              ? { evidenceText: mandatory.evidenceText }
              : {}),
          }
        : {};
      if (mandatory.targetId === undefined) {
        report({
          code: mandatory.code,
          severity: "blocking",
          message: mandatory.message,
          ...sourceFields,
        });
        continue;
      }
      const targetKey = mandatory.targetId.toLowerCase();
      const currentEntity = currentEntities.get(targetKey);
      const expectedSnapshot = verifiedSnapshots?.get(targetKey);
      const entityIntact =
        currentEntity !== undefined &&
        (expectedSnapshot === undefined || isDeepStrictEqual(expectedSnapshot, currentEntity));
      report({
        code: mandatory.code,
        severity: "blocking",
        targetId: entityIntact ? mandatory.targetId : candidate.id,
        message: entityIntact
          ? mandatory.message
          : `${mandatory.message} (Promoted to candidate after post-conversion structural modification.)`,
        ...sourceFields,
      });
    }
  }

  // Independently enforce targeted supplemental review dependencies (PF062A-03) even when an
  // adapter deletes, downgrades, or replaces extractionIssues or modifies/removes an entity.
  if (
    trust.mandatorySupplementalDependencies &&
    trust.mandatorySupplementalDependencies.length > 0
  ) {
    supplementalReviewIssues(
      evidence.documentId,
      trust.mandatorySupplementalDependencies,
      (targetId) => {
        const targetKey = targetId.toLowerCase();
        const currentEntity = currentEntities.get(targetKey);
        const expectedSnapshot = verifiedSnapshots?.get(targetKey);
        const intact =
          currentEntity !== undefined &&
          (expectedSnapshot === undefined || isDeepStrictEqual(expectedSnapshot, currentEntity));
        return { targetId: intact ? targetId : candidate.id, intact };
      },
    ).forEach(report);
  }
  reconcile(candidate, report);
  const doubts = new Set(
    candidate.extractionIssues
      .filter((issue) => !issue.resolution)
      .map((issue) => issue.targetId?.toLowerCase()),
  );
  function checkDoubts(item: ExamBlueprintCandidateItem): boolean {
    const id = item.id.toLowerCase();
    if (item.kind === "group" && item.children.some(checkDoubts)) doubts.add(id);
    return doubts.has(id);
  }
  for (const section of candidate.sections) section.items.forEach(checkDoubts);
  for (const issue of candidate.extractionIssues) {
    if (issue.resolution && doubts.has(issue.targetId?.toLowerCase())) delete issue.resolution;
  }
  checkGenerationOutputSize(candidate, MAX_BLUEPRINT_CANDIDATE_BYTES, "The extracted candidate");
  const result = ExamBlueprintCandidateSchema.safeParse(candidate);
  if (!result.success) return invalid();
  return result.data;
}
