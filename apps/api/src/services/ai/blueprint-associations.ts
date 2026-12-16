import { isDeepStrictEqual } from "node:util";
import type {
  ExamBlueprintCandidate,
  ExamBlueprintExtractionIssue,
  StatedMarkTotal,
} from "@paperforge/shared";
import type { SourceContext } from "../source-context.js";
import type { Observations } from "./blueprint-observations.js";
import { readSignals, sectionKey, type Signal } from "./blueprint-signals.js";
import type { StructuralEvidence, SupplementalStructuralEntry } from "./structural-evidence.js";

export interface SourceQuestionRecord {
  readonly sectionKey: string | undefined;
  readonly questionNumber: number;
  occurrences: number;
  firstPosition: number;
  readonly labelSegmentIds: Set<string>;
  readonly labelSignalTexts: Set<string>;
  readonly memberSegmentIds: Set<string>;
  hasObservedChildren: boolean;
}

export interface SourceSectionIndex {
  readonly sectionKey: string | undefined;
  readonly headingSegmentIds: Set<string>;
  readonly sectionSegmentIds: Set<string>;
  readonly questions: Map<number, SourceQuestionRecord>;
}

export interface SourceStructureIndex {
  readonly documentId: string;
  readonly hasNamedSections: boolean;
  readonly sections: Map<string | undefined, SourceSectionIndex>;
  readonly segmentSections: Map<string, Set<string | undefined>>;
  readonly segmentQuestions: Map<string, Set<string>>;
  readonly segmentLabelQuestions: Map<string, Set<string>>;
  readonly entryPositionBySegmentId: Map<string, number>;
}

export interface TrustedBlueprintBinding {
  readonly kind: "offline" | "verified-provider";
  readonly labels: ReadonlyMap<string, number>;
  readonly supplementalEntries?: ReadonlyMap<string, SupplementalStructuralEntry>;
}

interface StoredBlueprintBinding {
  readonly kind: "offline" | "verified-provider";
  readonly sections: ExamBlueprintCandidate["sections"];
  readonly labels: Map<string, number>;
  readonly supplementalEntries?: Map<string, SupplementalStructuralEntry>;
}

/**
 * Private WeakMap binding trusted group-label ownership and verified supplemental-evidence
 * admissions to the exact issued `SourceContext` object and detached `sections` snapshot.
 * Any post-adapter mutation to `candidate.sections` invalidates the binding.
 */
const verifiedBindings = new WeakMap<SourceContext, StoredBlueprintBinding>();

export function registerVerifiedProviderBinding(
  context: SourceContext,
  sections: ExamBlueprintCandidate["sections"],
  labels: ReadonlyMap<string, number>,
  supplementalEntries?: ReadonlyMap<string, SupplementalStructuralEntry>,
): void {
  verifiedBindings.set(context, {
    kind: "verified-provider",
    sections: structuredClone(sections),
    labels: new Map(labels),
    ...(supplementalEntries && supplementalEntries.size > 0
      ? { supplementalEntries: new Map(supplementalEntries) }
      : {}),
  });
}

export function lookupVerifiedProviderBinding(
  context: SourceContext,
  candidate: ExamBlueprintCandidate,
): TrustedBlueprintBinding | undefined {
  const binding = verifiedBindings.get(context);
  if (!binding || !isDeepStrictEqual(binding.sections, candidate.sections)) {
    return undefined;
  }
  return {
    kind: binding.kind,
    labels: new Map(binding.labels),
    ...(binding.supplementalEntries
      ? { supplementalEntries: new Map(binding.supplementalEntries) }
      : {}),
  };
}

export function questionOwnerKey(secKey: string | undefined, questionNumber: number): string {
  return `${secKey ?? "<unnamed>"}::${questionNumber}`;
}

function addSetMap<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let set = map.get(key);
  if (!set) {
    set = new Set<V>();
    map.set(key, set);
  }
  set.add(value);
}

function startsChildren(text: string, question: number | undefined): boolean {
  const child = text.match(/^(?:(?:question|q)?\s*\.?\s*(\d+)\s*)?\([a-z]\)/i);
  return Boolean(child && (child[1] === undefined || Number(child[1]) === question));
}

function classifyTotalScope(
  text: string,
  section: string | undefined,
  seenSectionQuestions: boolean,
  headingsCount: number,
): {
  scope: "paper" | "section" | "group" | "unresolved";
  ownerSection: string | undefined;
  namedQuestion: number | undefined;
} {
  const offered = /\boffered\b/i.test(text);
  const required = /\brequired\b/i.test(text);
  const ownerSection = sectionKey(text);
  const group = /\b(?:group|question|q\d*)\b/i.test(text);
  const named = text.match(/\b(?:question|q)\s*(\d+)/i);
  const part = /\b(?:section|part)\b/i.test(text);
  const paper = /\b(?:paper|exam|examination)\b/i.test(text);
  let scope: "paper" | "section" | "group" | "unresolved" = "paper";
  if ((paper && (part || group)) || (offered && required) || (part && group)) {
    scope = "unresolved";
  } else if (group) {
    scope = "group";
  } else if (part || (!paper && section && !seenSectionQuestions)) {
    scope = "section";
  } else if (!paper && !offered && !required && headingsCount > 1) {
    scope = "unresolved";
  }
  return {
    scope,
    ownerSection,
    namedQuestion: named ? Number(named[1]) : undefined,
  };
}

/**
 * Builds an independent structural ownership index directly from authoritative native
 * `StructuralEvidence` entries using the accepted PF-06.1 signal scanner.
 */
export function buildSourceStructureIndex(evidence: StructuralEvidence): SourceStructureIndex {
  const sections = new Map<string | undefined, SourceSectionIndex>();
  const segmentSections = new Map<string, Set<string | undefined>>();
  const segmentQuestions = new Map<string, Set<string>>();
  const segmentLabelQuestions = new Map<string, Set<string>>();
  const entryPositionBySegmentId = new Map<string, number>();

  const ensureSection = (secKey: string | undefined): SourceSectionIndex => {
    let record = sections.get(secKey);
    if (!record) {
      record = {
        sectionKey: secKey,
        headingSegmentIds: new Set(),
        sectionSegmentIds: new Set(),
        questions: new Map(),
      };
      sections.set(secKey, record);
    }
    return record;
  };

  for (const entry of evidence.entries) {
    entryPositionBySegmentId.set(entry.segment.id.toLowerCase(), entry.position);
  }

  const events = readSignals(evidence.entries);
  const registerOnly = !events.some((event) => event.kind === "label" && /\d/.test(event.text));
  const namedHeadings = new Set(
    events.filter((event) => event.kind === "section").map((event) => sectionKey(event.text)),
  );
  const signalsBySegment = new Map<string, Signal[]>();
  for (const event of events) {
    const segId = event.segmentId.toLowerCase();
    const list = signalsBySegment.get(segId);
    if (list) list.push(event);
    else signalsBySegment.set(segId, [event]);
  }

  let currentSection: string | undefined;
  let currentQuestion: number | undefined;
  let openPage: number | undefined;
  let markingStarted = false;
  const sectionsWithQuestions = new Set<string | undefined>();

  const recordQuestionSegment = (
    secKey: string | undefined,
    questionNumber: number,
    segId: string,
  ): void => {
    const sec = ensureSection(secKey);
    const qRec = sec.questions.get(questionNumber);
    if (!qRec) return;
    qRec.memberSegmentIds.add(segId);
    addSetMap(segmentQuestions, segId, questionOwnerKey(secKey, questionNumber));
  };

  for (const entry of evidence.entries) {
    const segId = entry.segment.id.toLowerCase();
    if (!entry.rows) {
      const lines = entry.segment.text.split(/\r?\n/);
      if (
        lines.some((line) =>
          /^(?:marking scheme|model answers?|grading criteria|answer key|rubric)\b/i.test(
            line.trim(),
          ),
        )
      ) {
        markingStarted = true;
      }
    }
    if (markingStarted) {
      continue;
    }

    const segEvents = signalsBySegment.get(segId) ?? [];
    if (entry.breakBefore) {
      currentQuestion = undefined;
      openPage = undefined;
    }

    if (segEvents.length === 0) {
      // Non-signal prose line (e.g., stem continuation): associate with active section/question.
      const sec = ensureSection(currentSection);
      sec.sectionSegmentIds.add(segId);
      addSetMap(segmentSections, segId, currentSection);
      if (currentQuestion !== undefined) {
        recordQuestionSegment(currentSection, currentQuestion, segId);
      }
      continue;
    }

    for (const event of segEvents) {
      const text = event.text;
      if (event.kind === "section") {
        const key = sectionKey(text);
        if (key !== currentSection) {
          currentQuestion = undefined;
          openPage = undefined;
        }
        currentSection = key;
        const sec = ensureSection(currentSection);
        sec.headingSegmentIds.add(segId);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, currentSection);
      } else if (event.kind === "gap") {
        currentQuestion = undefined;
        openPage = undefined;
      } else if (event.kind === "continuation") {
        const continuedNum = Number(text.match(/\d+/)?.[0]);
        if (
          currentQuestion !== undefined &&
          openPage !== undefined &&
          event.page === openPage + 1 &&
          continuedNum === currentQuestion &&
          !text.includes("(")
        ) {
          openPage = event.page;
          const sec = ensureSection(currentSection);
          sec.sectionSegmentIds.add(segId);
          addSetMap(segmentSections, segId, currentSection);
          recordQuestionSegment(currentSection, currentQuestion, segId);
        } else {
          currentQuestion = undefined;
          openPage = undefined;
        }
      } else if (event.kind === "uncertainNumber" || (event.kind === "row" && !registerOnly)) {
        const sec = ensureSection(currentSection);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, currentSection);
        openPage = undefined;
      } else if (event.kind === "label" || (registerOnly && event.kind === "row")) {
        const sec = ensureSection(currentSection);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, currentSection);

        if (currentQuestion !== undefined && startsChildren(text, currentQuestion)) {
          const parentRec = sec.questions.get(currentQuestion);
          if (parentRec) {
            parentRec.hasObservedChildren = true;
            parentRec.memberSegmentIds.add(segId);
            addSetMap(segmentQuestions, segId, questionOwnerKey(currentSection, currentQuestion));
          }
        }

        const digits = text.match(/\d+/);
        if (!digits) {
          if (currentQuestion !== undefined) {
            recordQuestionSegment(currentSection, currentQuestion, segId);
          }
          continue;
        }

        const qNum = Number(digits[0]);
        const isCombinedSameQuestion = qNum === currentQuestion && text.includes("(");
        let qRec = sec.questions.get(qNum);
        if (!qRec) {
          qRec = {
            sectionKey: currentSection,
            questionNumber: qNum,
            occurrences: 0,
            firstPosition: entry.position,
            labelSegmentIds: new Set(),
            labelSignalTexts: new Set(),
            memberSegmentIds: new Set(),
            hasObservedChildren: false,
          };
          sec.questions.set(qNum, qRec);
        }
        if (!isCombinedSameQuestion) {
          qRec.occurrences += 1;
          qRec.labelSegmentIds.add(segId);
          qRec.labelSignalTexts.add(text);
          addSetMap(segmentLabelQuestions, segId, questionOwnerKey(currentSection, qNum));
        }
        if (text.includes("(")) {
          qRec.hasObservedChildren = true;
        }
        qRec.memberSegmentIds.add(segId);
        addSetMap(segmentQuestions, segId, questionOwnerKey(currentSection, qNum));
        sectionsWithQuestions.add(currentSection);
        currentQuestion = qNum;
        openPage = event.kind === "label" && !text.includes("(") ? event.page : undefined;
      } else if (event.kind === "allocation") {
        const sec = ensureSection(currentSection);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, currentSection);
        if (currentQuestion !== undefined) {
          recordQuestionSegment(currentSection, currentQuestion, segId);
        }
      } else if (event.kind === "total") {
        const classified = classifyTotalScope(
          text,
          currentSection,
          sectionsWithQuestions.has(currentSection),
          namedHeadings.size,
        );
        const targetSection = classified.ownerSection ?? currentSection;
        const sec = ensureSection(targetSection);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, targetSection);
        if (classified.scope === "group") {
          const targetQ = classified.namedQuestion ?? currentQuestion;
          if (targetQ !== undefined) {
            recordQuestionSegment(targetSection, targetQ, segId);
          }
        }
      } else {
        const sec = ensureSection(currentSection);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, currentSection);
      }
    }
  }

  return {
    documentId: evidence.documentId,
    hasNamedSections: namedHeadings.size > 0,
    sections,
    segmentSections,
    segmentQuestions,
    segmentLabelQuestions,
    entryPositionBySegmentId,
  };
}

export interface AliasResolutionLike {
  readonly alias: string;
  readonly segmentId: string;
  readonly position: number;
  readonly isSupplemental: boolean;
}

export interface ProviderStatedTotalLink {
  readonly statedTotal: StatedMarkTotal;
  readonly alias: AliasResolutionLike;
  readonly excerpt: string;
}

export interface ProviderConvertedSubItemMeta {
  readonly id: string;
  readonly kind: "question" | "group";
  readonly evidenceAliases: readonly AliasResolutionLike[];
  readonly statedTotals: readonly ProviderStatedTotalLink[];
  readonly childAliases: readonly AliasResolutionLike[];
}

export interface ProviderConvertedTopItemMeta {
  readonly id: string;
  readonly kind: "question" | "group";
  readonly printedLabel: string | null;
  readonly labelAlias: AliasResolutionLike | null;
  readonly labelExcerpt: string | null;
  readonly evidenceAliases: readonly AliasResolutionLike[];
  readonly descendantAliases: readonly AliasResolutionLike[];
  readonly statedTotals: readonly ProviderStatedTotalLink[];
  readonly subGroups: readonly {
    readonly id: string;
    readonly statedTotals: readonly ProviderStatedTotalLink[];
  }[];
}

export interface ProviderConvertedSectionMeta {
  readonly id: string;
  readonly title: string | undefined;
  readonly evidenceAliases: readonly AliasResolutionLike[];
  readonly statedTotals: readonly ProviderStatedTotalLink[];
  readonly items: readonly ProviderConvertedTopItemMeta[];
}

export interface VerifiedAssociationResult {
  readonly verifiedGroupLabels: Map<string, number>;
  readonly issues: ExamBlueprintExtractionIssue[];
  /** Filtered stated totals per entity ID after removing unverified transfers or duplicates. */
  readonly acceptedStatedTotalsById: Map<string, StatedMarkTotal[]>;
}

const TOP_LEVEL_LABEL_PATTERN = /^(?:(?:question|q)\s*\.?\s*)?(\d{1,6})(?:[.)])?$/i;

export function parseTopLevelPrintedQuestionNumber(label: string | null): number | undefined {
  if (label === null) return undefined;
  const trimmed = label.trim();
  const match = TOP_LEVEL_LABEL_PATTERN.exec(trimmed);
  if (!match) return undefined;
  const value = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

function excerptIdentifiesQuestionNumber(excerpt: string, questionNumber: number): boolean {
  const trimmed = excerpt.trim();
  const explicitMatches = Array.from(
    trimmed.matchAll(/\b(?:question|q)\s*\.?\s*(\d{1,6})\b/gi),
    (match) => Number.parseInt(match[1]!, 10),
  );
  if (explicitMatches.length > 0) {
    return explicitMatches.every((value) => value === questionNumber);
  }
  const numberedMatches = Array.from(
    trimmed.matchAll(/(?:^|(?<=\s))(\d{1,6})(?:[.)](?=\s|$)|\s*\([a-z]{1,5}\))/gi),
    (match) => Number.parseInt(match[1]!, 10),
  );
  if (numberedMatches.length > 0) {
    return numberedMatches.every((value) => value === questionNumber);
  }
  return parseTopLevelPrintedQuestionNumber(trimmed) === questionNumber;
}

function aliasBelongsExclusivelyToOtherSection(
  sourceIndex: SourceStructureIndex,
  alias: AliasResolutionLike,
  expectedSecKey: string | undefined,
): boolean {
  if (alias.isSupplemental) return false;
  const segSections = sourceIndex.segmentSections.get(alias.segmentId.toLowerCase());
  if (!segSections || segSections.size === 0) return false;
  return !segSections.has(expectedSecKey);
}

function aliasBelongsExclusivelyToOtherQuestion(
  sourceIndex: SourceStructureIndex,
  alias: AliasResolutionLike,
  expectedSecKey: string | undefined,
  expectedQNum: number,
): boolean {
  if (alias.isSupplemental) return false;
  const segQuestions = sourceIndex.segmentQuestions.get(alias.segmentId.toLowerCase());
  if (!segQuestions || segQuestions.size === 0) return false;
  return !segQuestions.has(questionOwnerKey(expectedSecKey, expectedQNum));
}

function hasAnyExclusiveSegment(
  sourceIndex: SourceStructureIndex,
  sourceQ: SourceQuestionRecord,
): boolean {
  const owner = questionOwnerKey(sourceQ.sectionKey, sourceQ.questionNumber);
  for (const segId of sourceQ.memberSegmentIds) {
    const owners = sourceIndex.segmentQuestions.get(segId);
    if (owners && owners.size === 1 && owners.has(owner)) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies source-to-candidate associations for AI-converted sections and top-level groups.
 *
 * A top-level group receives a verified `(groupId -> questionNumber)` association ONLY when:
 * 1. Its parent section resolves unambiguously to an observed source section.
 * 2. Its printed label parses cleanly to a single top-level question number unique within
 *    both the source section and the converted candidate section.
 * 3. Its `labelAlias` points to an authoritative native segment where the independent scanner
 *    observed that question's top-level label, with consistent `labelExcerpt` when supplied
 *    (and required if multiple top-level questions share a segment).
 * 4. The authoritative source question exhibits observed child structure (`hasObservedChildren`),
 *    and in multi-question sections does not rely solely on a monolithic shared segment without
 *    exclusive segments.
 * 5. Every evidence alias on the group and its descendants is native and belongs to that
 *    source question's verified segment span (never a different question or section).
 * 6. No competing/duplicated printed totals are silently transferred across sections or groups.
 */
export function verifyProviderGroupAssociations(
  sourceIndex: SourceStructureIndex,
  observations: Observations,
  sections: readonly ProviderConvertedSectionMeta[],
): VerifiedAssociationResult {
  const verifiedGroupLabels = new Map<string, number>();
  const issues: ExamBlueprintExtractionIssue[] = [];
  const acceptedStatedTotalsById = new Map<string, StatedMarkTotal[]>();

  const hasObservedGroupTotals = observations.totals.some((total) => total.scope === "group");
  const observedGroupTotalSegments = new Set(
    observations.totals
      .filter((total) => total.scope === "group")
      .map((total) => total.signal.segmentId.toLowerCase()),
  );

  // Count normalized section designations across candidate sections.
  const candidateSectionKeyCounts = new Map<string | undefined, number>();
  for (const section of sections) {
    const key = sectionKey(section.title);
    candidateSectionKeyCounts.set(key, (candidateSectionKeyCounts.get(key) ?? 0) + 1);
  }

  // Track claimed source total occurrences across groups/subgroups to block duplication.
  const claimedGroupTotals = new Map<string, { ownerId: string; segmentId: string }>();

  const blockIssue = (
    targetId: string,
    message: string,
    alias?: AliasResolutionLike | null,
    excerpt?: string | null,
  ) => {
    issues.push({
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      targetId,
      message,
      ...(alias
        ? {
            sourceReference: {
              documentId: sourceIndex.documentId,
              segmentId: alias.segmentId,
            },
            ...(excerpt ? { evidenceText: excerpt } : {}),
          }
        : {}),
    });
  };

  for (const section of sections) {
    const secKey = sectionKey(section.title);
    const keyCount = candidateSectionKeyCounts.get(secKey) ?? 0;
    const sectionExistsInSource = sourceIndex.sections.has(secKey);
    const hasCrossSectionAlias = section.evidenceAliases.some((alias) =>
      aliasBelongsExclusivelyToOtherSection(sourceIndex, alias, secKey),
    );
    const sectionOwned =
      keyCount === 1 &&
      !hasCrossSectionAlias &&
      ((secKey !== undefined && sectionExistsInSource) ||
        (secKey === undefined && !sourceIndex.hasNamedSections && sections.length === 1));

    if (hasCrossSectionAlias && secKey !== undefined && sectionExistsInSource) {
      const badAlias = section.evidenceAliases.find((alias) =>
        aliasBelongsExclusivelyToOtherSection(sourceIndex, alias, secKey),
      );
      blockIssue(
        section.id,
        "Verify section evidence: an alias belongs to a different source section.",
        badAlias,
      );
    }

    // Validate section-level stated totals against cross-section transfer.
    const acceptedSectionTotals: StatedMarkTotal[] = [];
    for (const totalLink of section.statedTotals) {
      if (
        sectionOwned &&
        aliasBelongsExclusivelyToOtherSection(sourceIndex, totalLink.alias, secKey)
      ) {
        blockIssue(
          section.id,
          "Verify a section total citing evidence from a different source section.",
          totalLink.alias,
          totalLink.excerpt,
        );
        continue;
      }
      acceptedSectionTotals.push(totalLink.statedTotal);
    }
    if (acceptedSectionTotals.length > 0) {
      acceptedStatedTotalsById.set(section.id, acceptedSectionTotals);
    }

    // Count claimed printed question numbers in this section to detect duplicate claims.
    const claimedNumbers = new Map<number, number>();
    for (const item of section.items) {
      const parsedNum = parseTopLevelPrintedQuestionNumber(item.printedLabel);
      if (parsedNum !== undefined) {
        claimedNumbers.set(parsedNum, (claimedNumbers.get(parsedNum) ?? 0) + 1);
      }
    }

    for (const [num, count] of claimedNumbers) {
      if (count > 1) {
        blockIssue(section.id, `Ambiguous duplicate source question claim for question ${num}.`);
      }
    }

    let previousVerifiedPosition: number | undefined;
    let orderFlagged = false;
    const sourceSection = sectionOwned ? sourceIndex.sections.get(secKey) : undefined;

    for (const item of section.items) {
      const parsedNum = parseTopLevelPrintedQuestionNumber(item.printedLabel);
      const sourceQ =
        sourceSection && parsedNum !== undefined
          ? sourceSection.questions.get(parsedNum)
          : undefined;

      // Check monotonic source order across items with a verified native label/evidence anchor.
      const nativeAnchor =
        item.labelAlias && !item.labelAlias.isSupplemental
          ? item.labelAlias
          : item.evidenceAliases.find((alias) => !alias.isSupplemental);
      const itemPosition =
        sourceQ &&
        item.labelAlias &&
        !item.labelAlias.isSupplemental &&
        sourceQ.labelSegmentIds.has(item.labelAlias.segmentId.toLowerCase())
          ? sourceQ.firstPosition
          : nativeAnchor?.position;

      if (
        itemPosition !== undefined &&
        previousVerifiedPosition !== undefined &&
        itemPosition < previousVerifiedPosition &&
        !orderFlagged
      ) {
        orderFlagged = true;
        blockIssue(
          section.id,
          "Verify question order: extracted items do not follow source document order.",
          nativeAnchor,
        );
      }
      if (itemPosition !== undefined) {
        previousVerifiedPosition = Math.max(previousVerifiedPosition ?? itemPosition, itemPosition);
      }

      // Check cross-section or cross-question conflicts on item & descendant aliases even for leaves.
      const allItemAliases: AliasResolutionLike[] = [
        ...(item.labelAlias ? [item.labelAlias] : []),
        ...item.evidenceAliases,
        ...item.descendantAliases,
      ];

      if (sectionOwned) {
        const wrongSectionAlias = allItemAliases.find((alias) =>
          aliasBelongsExclusivelyToOtherSection(sourceIndex, alias, secKey),
        );
        if (wrongSectionAlias) {
          blockIssue(
            item.id,
            "Verify item association: cited evidence belongs to a different source section.",
            wrongSectionAlias,
          );
        }
      }

      if (item.kind !== "group") {
        // For leaf items, flag explicit mismatch if labelAlias points to a different question.
        if (
          sectionOwned &&
          parsedNum !== undefined &&
          item.labelAlias &&
          !item.labelAlias.isSupplemental &&
          sourceSection &&
          sourceQ &&
          !sourceQ.labelSegmentIds.has(item.labelAlias.segmentId.toLowerCase())
        ) {
          blockIssue(
            item.id,
            "Verify item association: label evidence alias does not match the claimed question.",
            item.labelAlias,
            item.labelExcerpt,
          );
        }
        continue;
      }

      // --- Top-level GROUP association verification ---
      let groupVerified = false;
      let verifiedSourceQ: SourceQuestionRecord | undefined;

      if (
        sectionOwned &&
        parsedNum !== undefined &&
        claimedNumbers.get(parsedNum) === 1 &&
        sourceQ !== undefined &&
        sourceQ.occurrences === 1 &&
        sourceQ.hasObservedChildren &&
        item.labelAlias !== null &&
        !item.labelAlias.isSupplemental
      ) {
        const labelSegId = item.labelAlias.segmentId.toLowerCase();
        const labelMatchesSegment = sourceQ.labelSegmentIds.has(labelSegId);
        const labelsOnSeg = sourceIndex.segmentLabelQuestions.get(labelSegId);
        const sharedLabelSegment = (labelsOnSeg?.size ?? 0) > 1;
        const excerptConsistent =
          item.labelExcerpt !== null
            ? excerptIdentifiesQuestionNumber(item.labelExcerpt, parsedNum)
            : !sharedLabelSegment;
        const monolithicMultiQuestionAmbiguity =
          sharedLabelSegment &&
          sourceSection!.questions.size > 1 &&
          !hasAnyExclusiveSegment(sourceIndex, sourceQ);

        const hasSupplementalInGroup = allItemAliases.some((alias) => alias.isSupplemental);
        const allAliasesInQuestionSpan =
          allItemAliases.length > 0 &&
          allItemAliases.every((alias) => {
            if (alias.isSupplemental) return false;
            const segId = alias.segmentId.toLowerCase();
            return (
              sourceQ.memberSegmentIds.has(segId) &&
              !aliasBelongsExclusivelyToOtherSection(sourceIndex, alias, secKey) &&
              !aliasBelongsExclusivelyToOtherQuestion(sourceIndex, alias, secKey, parsedNum)
            );
          });

        if (
          labelMatchesSegment &&
          excerptConsistent &&
          !monolithicMultiQuestionAmbiguity &&
          !hasSupplementalInGroup &&
          allAliasesInQuestionSpan
        ) {
          groupVerified = true;
          verifiedSourceQ = sourceQ;
          verifiedGroupLabels.set(item.id, parsedNum);
        } else if (
          item.labelAlias &&
          !item.labelAlias.isSupplemental &&
          (!labelMatchesSegment ||
            !excerptConsistent ||
            allItemAliases.some((alias) =>
              aliasBelongsExclusivelyToOtherQuestion(sourceIndex, alias, secKey, parsedNum),
            ))
        ) {
          const conflictingAlias =
            allItemAliases.find((alias) =>
              aliasBelongsExclusivelyToOtherQuestion(sourceIndex, alias, secKey, parsedNum),
            ) ?? item.labelAlias;
          blockIssue(
            item.id,
            "Verify group association: cited evidence conflicts with the claimed source question.",
            conflictingAlias,
          );
        }
      } else if (
        sectionOwned &&
        parsedNum !== undefined &&
        item.labelAlias &&
        !item.labelAlias.isSupplemental &&
        sourceQ &&
        !sourceQ.labelSegmentIds.has(item.labelAlias.segmentId.toLowerCase())
      ) {
        blockIssue(
          item.id,
          "Verify group association: label evidence alias does not match the claimed source question.",
          item.labelAlias,
          item.labelExcerpt,
        );
      }

      // --- Top-level GROUP statedTotals verification (anti-transfer & anti-duplication) ---
      const acceptedGroupTotals: StatedMarkTotal[] = [];
      for (const totalLink of item.statedTotals) {
        const segId = totalLink.alias.segmentId.toLowerCase();
        const totalOccurrenceKey = `${segId}::${totalLink.statedTotal.marksHundredths}::${totalLink.statedTotal.basis}`;
        if (groupVerified && verifiedSourceQ) {
          if (
            totalLink.alias.isSupplemental ||
            !verifiedSourceQ.memberSegmentIds.has(segId) ||
            aliasBelongsExclusivelyToOtherQuestion(sourceIndex, totalLink.alias, secKey, parsedNum!)
          ) {
            blockIssue(
              item.id,
              "Verify a printed total citing evidence outside this group's verified source span.",
              totalLink.alias,
              totalLink.excerpt,
            );
            continue;
          }
        } else if (
          hasObservedGroupTotals ||
          (sectionOwned &&
            aliasBelongsExclusivelyToOtherSection(sourceIndex, totalLink.alias, secKey))
        ) {
          // Group ownership is unverified: do not allow transferring an observed group total.
          blockIssue(
            item.id,
            "Verify an unverified group total whose source ownership could not be established.",
            totalLink.alias,
            totalLink.excerpt,
          );
          continue;
        }
        const priorClaim = claimedGroupTotals.get(totalOccurrenceKey);
        if (priorClaim && priorClaim.ownerId !== item.id) {
          blockIssue(
            item.id,
            "Verify a printed total duplicated from another question group.",
            totalLink.alias,
            totalLink.excerpt,
          );
          blockIssue(
            priorClaim.ownerId,
            "Verify a printed total claimed by multiple question groups.",
            totalLink.alias,
            totalLink.excerpt,
          );
          continue;
        }
        claimedGroupTotals.set(totalOccurrenceKey, { ownerId: item.id, segmentId: segId });
        acceptedGroupTotals.push(totalLink.statedTotal);
      }
      if (acceptedGroupTotals.length > 0) {
        acceptedStatedTotalsById.set(item.id, acceptedGroupTotals);
      }

      // --- Level-2 SUBGROUP statedTotals verification (prevent smuggling top-level totals) ---
      for (const subGroup of item.subGroups) {
        const acceptedSubTotals: StatedMarkTotal[] = [];
        for (const totalLink of subGroup.statedTotals) {
          const segId = totalLink.alias.segmentId.toLowerCase();
          const totalOccurrenceKey = `${segId}::${totalLink.statedTotal.marksHundredths}::${totalLink.statedTotal.basis}`;
          if (groupVerified && verifiedSourceQ) {
            if (
              totalLink.alias.isSupplemental ||
              !verifiedSourceQ.memberSegmentIds.has(segId) ||
              aliasBelongsExclusivelyToOtherQuestion(
                sourceIndex,
                totalLink.alias,
                secKey,
                parsedNum!,
              )
            ) {
              blockIssue(
                subGroup.id,
                "Verify a subgroup total citing evidence outside the parent group's source span.",
                totalLink.alias,
                totalLink.excerpt,
              );
              continue;
            }
          } else if (
            observedGroupTotalSegments.has(segId) ||
            (sectionOwned &&
              aliasBelongsExclusivelyToOtherSection(sourceIndex, totalLink.alias, secKey))
          ) {
            blockIssue(
              subGroup.id,
              "Verify a subgroup total citing an unverified top-level or foreign total.",
              totalLink.alias,
              totalLink.excerpt,
            );
            continue;
          }
          const priorClaim = claimedGroupTotals.get(totalOccurrenceKey);
          if (priorClaim && priorClaim.ownerId !== subGroup.id) {
            blockIssue(
              subGroup.id,
              "Verify a subgroup total duplicated from another group.",
              totalLink.alias,
              totalLink.excerpt,
            );
            continue;
          }
          claimedGroupTotals.set(totalOccurrenceKey, { ownerId: subGroup.id, segmentId: segId });
          acceptedSubTotals.push(totalLink.statedTotal);
        }
        if (acceptedSubTotals.length > 0) {
          acceptedStatedTotalsById.set(subGroup.id, acceptedSubTotals);
        }
      }
    }
  }

  return { verifiedGroupLabels, issues, acceptedStatedTotalsById };
}
