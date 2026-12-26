import {
  parseMarkUnits,
  type ExamBlueprintExtractionIssue,
  type StatedMarkTotal,
} from "@paperforge/shared";
import type { Observations } from "./blueprint-observations.js";
import { allocationValue, readSignals, sectionKey, type Signal } from "./blueprint-signals.js";
import type { StructuralEvidence } from "./structural-evidence.js";

const ROMANS = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];

export interface SourceSubpartRecord {
  readonly label: string;
  occurrences: number;
  readonly labelSegmentIds: Set<string>;
  /** Segments where Level-3 child signals or prose under this Level-2 subpart appeared. */
  readonly childSegmentIds: Set<string>;
  /** All native segments belonging to this Level-2 subpart span. */
  readonly memberSegmentIds: Set<string>;
  hasObservedLevel3Children: boolean;
  /**
   * Count of independently observed parent allocations on THIS specific Level-2 subpart
   * (e.g., `(a) [8 marks]` preceding `(i)`/`(ii)` under `(a)`), keyed by `${segId}::${units}`.
   */
  readonly totalOccurrences: Map<string, number>;
  /**
   * Every allocation printed on the Level-2 label itself, with the same key. Unlike
   * `totalOccurrences`, these count even when the Level-3 parts were not read natively.
   */
  readonly allocations: Map<string, number>;
}

export interface SourceQuestionRecord {
  readonly sectionKey: string | undefined;
  readonly questionNumber: number;
  occurrences: number;
  firstPosition: number;
  readonly labelSegmentIds: Set<string>;
  readonly labelSignalTexts: Set<string>;
  /** Segments where actual child/descendant signals or prose appeared (never standalone totals). */
  readonly descendantSegmentIds: Set<string>;
  /** Segments where top-level printed totals or parent allocations appeared. */
  readonly totalSegmentIds: Set<string>;
  /** Marks printed on the question itself, ahead of any part, keyed by `${segId}::${units}`. */
  readonly directTotals: Set<string>;
  /** All native segments belonging to this question span (labels, descendants, totals, prose). */
  readonly memberSegmentIds: Set<string>;
  hasObservedChildren: boolean;
  hasObservedSubgroups: boolean;
  /** Observed Level-2 alphabetic subparts keyed by lowercase label (e.g., `"a"`, `"b"`). */
  readonly level2Children: Map<string, SourceSubpartRecord>;
  /** Reverse index within this question: segmentId -> Level-2 subpart labels observed on that segment. */
  readonly segmentLevel2Owners: Map<string, Set<string>>;
  /** Reverse index within this question: segmentId -> Level-2 subpart labels owning Level-3 children on that segment. */
  readonly segmentLevel2ChildOwners: Map<string, Set<string>>;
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
  readonly segmentDescendantQuestions: Map<string, Set<string>>;
  /**
   * Count of independently observed Level-2 subgroup parent allocations (e.g., `(a) [8 marks]`
   * preceding Level-3 `(i)`/`(ii)` subparts) keyed by `${questionOwnerKey}::${segId}::${units}`.
   */
  readonly subgroupTotalOccurrences: Map<string, number>;
  readonly entryPositionBySegmentId: Map<string, number>;
  readonly inferredQuestions: readonly { sectionKey: string | undefined; signal: Signal }[];
}

export function questionOwnerKey(secKey: string | undefined, questionNumber: number): string {
  return `${secKey ?? "<unnamed>"}::${questionNumber}`;
}

function subgroupTotalKey(ownerKey: string, segId: string, marksHundredths: number): string {
  return `${ownerKey}::${segId.toLowerCase()}::${marksHundredths}`;
}

function addSetMap<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let set = map.get(key);
  if (!set) {
    set = new Set<V>();
    map.set(key, set);
  }
  set.add(value);
}

function incrementCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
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
 *
 * Explicitly separates:
 * - printed question label segments (`labelSegmentIds`),
 * - descendant/child segments (`descendantSegmentIds`, `segmentDescendantQuestions`),
 * - top-level printed-total segments (`totalSegmentIds`), and
 * - Level-2 subgroup allocation occurrences (`subgroupTotalOccurrences`).
 */
export function buildSourceStructureIndex(
  evidence: StructuralEvidence,
  events = readSignals(evidence.entries),
): SourceStructureIndex {
  const sections = new Map<string | undefined, SourceSectionIndex>();
  const segmentSections = new Map<string, Set<string | undefined>>();
  const segmentQuestions = new Map<string, Set<string>>();
  const segmentLabelQuestions = new Map<string, Set<string>>();
  const segmentDescendantQuestions = new Map<string, Set<string>>();
  const subgroupTotalOccurrences = new Map<string, number>();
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

  const registerOnly = !events.some((event) => event.kind === "label" && /\d/.test(event.text));
  const namedHeadings = new Set(
    events.filter((event) => event.kind === "section").map((event) => sectionKey(event.text)),
  );
  const signalsBySegment = new Map<string, Array<{ event: Signal; index: number }>>();
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]!;
    const segId = event.segmentId.toLowerCase();
    const list = signalsBySegment.get(segId);
    if (list) list.push({ event, index: i });
    else signalsBySegment.set(segId, [{ event, index: i }]);
  }

  const inferredQuestions: { sectionKey: string | undefined; signal: Signal }[] = [];
  let printedSection: string | undefined;
  for (const signal of events) {
    if (signal.kind === "section") printedSection = sectionKey(signal.text);
    if (signal.inferred) inferredQuestions.push({ sectionKey: printedSection, signal });
  }

  let currentSection: string | undefined;
  let currentQuestion: number | undefined;
  let openPage: number | undefined;
  let inChildOfCurrentQuestion = false;
  let activeLevel2Label: string | undefined;
  let activeLevel2Indent = 0;
  let activeLevel2HasChildren = false;
  let pendingLevel2Allocations: Array<{ segId: string; units: number }> = [];
  let markingStarted = false;
  const sectionsWithQuestions = new Set<string | undefined>();

  const resetQuestionState = () => {
    currentQuestion = undefined;
    openPage = undefined;
    inChildOfCurrentQuestion = false;
    activeLevel2Label = undefined;
    activeLevel2Indent = 0;
    activeLevel2HasChildren = false;
    pendingLevel2Allocations = [];
  };

  const resetChildState = () => {
    inChildOfCurrentQuestion = false;
    activeLevel2Label = undefined;
    activeLevel2Indent = 0;
    activeLevel2HasChildren = false;
    pendingLevel2Allocations = [];
  };

  const recordMemberSegment = (
    secKey: string | undefined,
    questionNumber: number,
    segId: string,
    asDescendant: boolean,
  ): void => {
    const sec = ensureSection(secKey);
    const qRec = sec.questions.get(questionNumber);
    if (!qRec) return;
    const owner = questionOwnerKey(secKey, questionNumber);
    qRec.memberSegmentIds.add(segId);
    addSetMap(segmentQuestions, segId, owner);
    if (asDescendant) {
      qRec.descendantSegmentIds.add(segId);
      addSetMap(segmentDescendantQuestions, segId, owner);
    }
  };

  const ensureLevel2Subpart = (qRec: SourceQuestionRecord, label: string): SourceSubpartRecord => {
    let subRec = qRec.level2Children.get(label);
    if (!subRec) {
      subRec = {
        label,
        occurrences: 0,
        labelSegmentIds: new Set(),
        childSegmentIds: new Set(),
        memberSegmentIds: new Set(),
        hasObservedLevel3Children: false,
        totalOccurrences: new Map(),
        allocations: new Map(),
      };
      qRec.level2Children.set(label, subRec);
    }
    return subRec;
  };

  const recordLevel2Segment = (
    qRec: SourceQuestionRecord,
    label: string,
    segId: string,
    asLevel3Child: boolean,
  ): void => {
    const subRec = ensureLevel2Subpart(qRec, label);
    subRec.memberSegmentIds.add(segId);
    addSetMap(qRec.segmentLevel2Owners, segId, label);
    if (asLevel3Child) {
      subRec.childSegmentIds.add(segId);
      addSetMap(qRec.segmentLevel2ChildOwners, segId, label);
    }
  };

  const commitPendingLevel2Allocations = (
    secKey: string | undefined,
    questionNumber: number,
    level2Label: string,
  ): void => {
    const sec = ensureSection(secKey);
    const qRec = sec.questions.get(questionNumber);
    const subRec = qRec ? ensureLevel2Subpart(qRec, level2Label) : undefined;
    const owner = questionOwnerKey(secKey, questionNumber);
    for (const alloc of pendingLevel2Allocations) {
      if (subRec) {
        incrementCount(subRec.totalOccurrences, `${alloc.segId.toLowerCase()}::${alloc.units}`);
      }
      incrementCount(subgroupTotalOccurrences, subgroupTotalKey(owner, alloc.segId, alloc.units));
    }
    pendingLevel2Allocations = [];
  };

  const nextLabelTextAfter = (eventIndex: number): string | undefined => {
    for (let j = eventIndex + 1; j < events.length; j += 1) {
      const candidate = events[j]!;
      if (candidate.kind === "allocation") continue;
      return candidate.kind === "label" ? candidate.text : undefined;
    }
    return undefined;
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
      resetQuestionState();
    }

    if (segEvents.length === 0) {
      const sec = ensureSection(currentSection);
      sec.sectionSegmentIds.add(segId);
      addSetMap(segmentSections, segId, currentSection);
      if (currentQuestion !== undefined) {
        recordMemberSegment(currentSection, currentQuestion, segId, inChildOfCurrentQuestion);
        if (activeLevel2Label !== undefined) {
          const qRec = sec.questions.get(currentQuestion);
          if (qRec) {
            recordLevel2Segment(qRec, activeLevel2Label, segId, activeLevel2HasChildren);
          }
        }
      }
      continue;
    }

    for (const { event, index: eventIndex } of segEvents) {
      const text = event.text;
      if (event.kind === "section") {
        const key = sectionKey(text);
        if (key !== currentSection) {
          resetQuestionState();
        }
        currentSection = key;
        const sec = ensureSection(currentSection);
        sec.headingSegmentIds.add(segId);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, currentSection);
      } else if (event.kind === "gap") {
        resetQuestionState();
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
          recordMemberSegment(currentSection, currentQuestion, segId, inChildOfCurrentQuestion);
          if (activeLevel2Label !== undefined) {
            const qRec = sec.questions.get(currentQuestion);
            if (qRec) {
              recordLevel2Segment(qRec, activeLevel2Label, segId, activeLevel2HasChildren);
            }
          }
        } else {
          resetQuestionState();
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

        const digits = text.match(/\d+/);
        const letters = Array.from(text.matchAll(/\(([a-z]+)\)/gi), (match) =>
          match[1]!.toLowerCase(),
        );

        if (!digits) {
          // Relative subpart label: `(a)`, `(i)`, `(a)(i)`, etc.
          if (currentQuestion === undefined) continue;
          const qRec = sec.questions.get(currentQuestion);
          if (!qRec) continue;
          qRec.hasObservedChildren = true;
          inChildOfCurrentQuestion = true;
          recordMemberSegment(currentSection, currentQuestion, segId, true);

          if (letters.length >= 2) {
            const subLabel = letters[0]!;
            const isNewSubpart = activeLevel2Label !== subLabel;
            qRec.hasObservedSubgroups = true;
            const subRec = ensureLevel2Subpart(qRec, subLabel);
            if (isNewSubpart) {
              subRec.occurrences += 1;
              subRec.labelSegmentIds.add(segId);
              pendingLevel2Allocations = [];
            } else {
              commitPendingLevel2Allocations(currentSection, currentQuestion, subLabel);
            }
            subRec.hasObservedLevel3Children = true;
            recordLevel2Segment(qRec, subLabel, segId, true);
            activeLevel2Label = subLabel;
            activeLevel2Indent = event.indent ?? 0;
            activeLevel2HasChildren = true;
          } else if (letters.length === 1) {
            const first = letters[0]!;
            const nextText = nextLabelTextAfter(eventIndex);
            const nextLetter = nextText?.match(/^\(([a-z]+)\)/i)?.[1]?.toLowerCase();
            const alphabeticSibling =
              activeLevel2Label !== undefined &&
              first === String.fromCharCode(activeLevel2Label.charCodeAt(0) + 1);
            const indented = (event.indent ?? 0) > activeLevel2Indent;
            const startsRoman = first === "i" && (nextLetter === "ii" || indented);
            const isRomanChild =
              activeLevel2Label !== undefined &&
              ROMANS.includes(first) &&
              (first.length > 1 || activeLevel2HasChildren || startsRoman || !alphabeticSibling);

            if (isRomanChild) {
              const subLabel = activeLevel2Label!;
              qRec.hasObservedSubgroups = true;
              activeLevel2HasChildren = true;
              const subRec = ensureLevel2Subpart(qRec, subLabel);
              subRec.hasObservedLevel3Children = true;
              commitPendingLevel2Allocations(currentSection, currentQuestion, subLabel);
              recordLevel2Segment(qRec, subLabel, segId, true);
            } else {
              activeLevel2Label = first;
              activeLevel2Indent = event.indent ?? 0;
              activeLevel2HasChildren = false;
              pendingLevel2Allocations = [];
              const subRec = ensureLevel2Subpart(qRec, first);
              subRec.occurrences += 1;
              subRec.labelSegmentIds.add(segId);
              recordLevel2Segment(qRec, first, segId, false);
            }
          }
          continue;
        }

        // Top-level or combined label carrying a question number (`Q1`, `Q4(a)`, `1(a)(i)`).
        const qNum = Number(digits[0]);
        const isCombinedSameQuestion = qNum === currentQuestion && letters.length > 0;
        let qRec = sec.questions.get(qNum);
        if (!qRec) {
          qRec = {
            sectionKey: currentSection,
            questionNumber: qNum,
            occurrences: 0,
            firstPosition: entry.position,
            labelSegmentIds: new Set(),
            labelSignalTexts: new Set(),
            descendantSegmentIds: new Set(),
            totalSegmentIds: new Set(),
            directTotals: new Set(),
            memberSegmentIds: new Set(),
            hasObservedChildren: false,
            hasObservedSubgroups: false,
            level2Children: new Map(),
            segmentLevel2Owners: new Map(),
            segmentLevel2ChildOwners: new Map(),
          };
          sec.questions.set(qNum, qRec);
        }
        const owner = questionOwnerKey(currentSection, qNum);
        if (!isCombinedSameQuestion) {
          qRec.occurrences += 1;
          qRec.labelSegmentIds.add(segId);
          qRec.labelSignalTexts.add(text);
          addSetMap(segmentLabelQuestions, segId, owner);
          resetChildState();
        }
        currentQuestion = qNum;
        openPage = event.kind === "label" && letters.length === 0 ? event.page : undefined;
        sectionsWithQuestions.add(currentSection);

        if (letters.length > 0) {
          qRec.hasObservedChildren = true;
          inChildOfCurrentQuestion = true;
          recordMemberSegment(currentSection, qNum, segId, true);
          if (letters.length >= 2) {
            const subLabel = letters[0]!;
            const isNewSubpart = activeLevel2Label !== subLabel;
            qRec.hasObservedSubgroups = true;
            const subRec = ensureLevel2Subpart(qRec, subLabel);
            if (isNewSubpart) {
              subRec.occurrences += 1;
              subRec.labelSegmentIds.add(segId);
              pendingLevel2Allocations = [];
            } else {
              commitPendingLevel2Allocations(currentSection, qNum, subLabel);
            }
            subRec.hasObservedLevel3Children = true;
            recordLevel2Segment(qRec, subLabel, segId, true);
            activeLevel2Label = subLabel;
            activeLevel2Indent = event.indent ?? 0;
            activeLevel2HasChildren = true;
          } else {
            const subLabel = letters[0]!;
            activeLevel2Label = subLabel;
            activeLevel2Indent = event.indent ?? 0;
            activeLevel2HasChildren = false;
            pendingLevel2Allocations = [];
            const subRec = ensureLevel2Subpart(qRec, subLabel);
            subRec.occurrences += 1;
            subRec.labelSegmentIds.add(segId);
            recordLevel2Segment(qRec, subLabel, segId, false);
          }
        } else {
          recordMemberSegment(currentSection, qNum, segId, false);
        }
      } else if (event.kind === "allocation") {
        const sec = ensureSection(currentSection);
        sec.sectionSegmentIds.add(segId);
        addSetMap(segmentSections, segId, currentSection);
        if (currentQuestion !== undefined) {
          const qRec = sec.questions.get(currentQuestion);
          if (inChildOfCurrentQuestion) {
            recordMemberSegment(currentSection, currentQuestion, segId, true);
            if (qRec && activeLevel2Label !== undefined) {
              recordLevel2Segment(qRec, activeLevel2Label, segId, activeLevel2HasChildren);
              if (!activeLevel2HasChildren) {
                const units = parseMarkUnits(allocationValue(event.text));
                if (units !== null) {
                  pendingLevel2Allocations.push({ segId, units });
                  incrementCount(
                    ensureLevel2Subpart(qRec, activeLevel2Label).allocations,
                    `${segId}::${units}`,
                  );
                }
              }
            }
          } else {
            recordMemberSegment(currentSection, currentQuestion, segId, false);
            qRec?.totalSegmentIds.add(segId);
            const units = parseMarkUnits(allocationValue(event.text));
            if (units !== null) qRec?.directTotals.add(`${segId}::${units}`);
          }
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
            const qRec = sec.questions.get(targetQ);
            recordMemberSegment(targetSection, targetQ, segId, false);
            qRec?.totalSegmentIds.add(segId);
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
    segmentDescendantQuestions,
    subgroupTotalOccurrences,
    entryPositionBySegmentId,
    inferredQuestions,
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
  readonly allocationChecked?: boolean;
  readonly alias: AliasResolutionLike;
  readonly excerpt: string;
}

export interface ProviderConvertedSubGroupMeta {
  readonly id: string;
  readonly printedLabel: string | null;
  readonly evidenceAliases: readonly AliasResolutionLike[];
  readonly childAliases: readonly AliasResolutionLike[];
  readonly statedTotals: readonly ProviderStatedTotalLink[];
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
  /** All Level-2 child printed labels (leaves and subgroups) for sibling uniqueness checks. */
  readonly childPrintedLabels: readonly (string | null)[];
  readonly subGroups: readonly ProviderConvertedSubGroupMeta[];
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
  /**
   * Totals printed on a native question whose parts were read only from supplemental evidence.
   * Native observations show that question without parts, so they cannot restate these totals.
   */
  readonly verifiedGroupTotals: Map<string, StatedMarkTotal[]>;
  readonly issues: ExamBlueprintExtractionIssue[];
  /** Filtered stated totals per entity ID after removing unverified transfers or duplicates. */
  readonly acceptedStatedTotalsById: Map<string, StatedMarkTotal[]>;
  /** Authoritative source links for each accepted stated total, keyed by entity ID. */
  readonly acceptedStatedTotalLinksById: Map<string, ProviderStatedTotalLink[]>;
}

const TOP_LEVEL_LABEL_PATTERN = /^(?:(?:question|q)\s*\.?\s*)?(\d{1,6})(?:[.)])?$/i;
const LEVEL2_LABEL_PATTERN =
  /^(?:(?:(?:question|q)\s*\.?\s*)?\d{1,6}\s*[.)]?\s*)?(?:\(([a-z])\)|([a-z])[.)]?)$/i;

export function parseTopLevelPrintedQuestionNumber(label: string | null): number | undefined {
  if (label === null) return undefined;
  const trimmed = label.trim();
  const match = TOP_LEVEL_LABEL_PATTERN.exec(trimmed);
  if (!match) return undefined;
  const value = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

export function parseLevel2SubpartLabel(label: string | null): string | undefined {
  if (label === null) return undefined;
  const trimmed = label.trim();
  const match = LEVEL2_LABEL_PATTERN.exec(trimmed);
  if (!match) return undefined;
  return (match[1] ?? match[2])!.toLowerCase();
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

function aliasBelongsExclusivelyToOtherSubpart(
  sourceQ: SourceQuestionRecord,
  alias: AliasResolutionLike,
  expectedSubLabel: string,
): boolean {
  if (alias.isSupplemental) return false;
  const owners = sourceQ.segmentLevel2Owners.get(alias.segmentId.toLowerCase());
  if (!owners || owners.size === 0) return false;
  return !owners.has(expectedSubLabel);
}

function subpartChildAliasHasReliableOwner(
  sourceQ: SourceQuestionRecord,
  sourceSub: SourceSubpartRecord,
  segId: string,
): boolean {
  if (!sourceSub.childSegmentIds.has(segId)) {
    return false;
  }
  const childOwners = sourceQ.segmentLevel2ChildOwners.get(segId);
  if (!childOwners || childOwners.size !== 1 || !childOwners.has(sourceSub.label)) {
    return false;
  }
  return true;
}

function descendantAliasHasExclusiveOwner(
  sourceIndex: SourceStructureIndex,
  sourceQ: SourceQuestionRecord,
  segId: string,
): boolean {
  const owner = questionOwnerKey(sourceQ.sectionKey, sourceQ.questionNumber);
  if (!sourceQ.descendantSegmentIds.has(segId)) {
    return false;
  }
  const descOwners = sourceIndex.segmentDescendantQuestions.get(segId);
  if (!descOwners || descOwners.size !== 1 || !descOwners.has(owner)) {
    return false;
  }
  const allOwners = sourceIndex.segmentQuestions.get(segId);
  if (allOwners && allOwners.size > 1) {
    const sectionPrefix = `${sourceQ.sectionKey ?? "<unnamed>"}::`;
    for (const candidateOwner of allOwners) {
      if (candidateOwner !== owner && candidateOwner.startsWith(sectionPrefix)) {
        return false;
      }
    }
  }
  return true;
}

/** Questions known only from their neighbours have no mark or total to reveal that a model dropped them. */
function droppedQuestions(
  { documentId, inferredQuestions, sections: sourceSections }: SourceStructureIndex,
  sections: readonly ProviderConvertedSectionMeta[],
): ExamBlueprintExtractionIssue[] {
  const dropped = new Map<string | undefined, Signal[]>();
  for (const { sectionKey: key, signal } of inferredQuestions) {
    const number = parseTopLevelPrintedQuestionNumber(signal.text);
    const recovered = sections.some((section) => {
      const title = sectionKey(section.title);
      return (
        (title === key || !sourceSections.has(title)) &&
        section.items.some(({ printedLabel, labelAlias, evidenceAliases }) => {
          const claimed = parseTopLevelPrintedQuestionNumber(printedLabel);
          return claimed === undefined
            ? [labelAlias, ...evidenceAliases].some(
                (alias) => alias?.segmentId.toLowerCase() === signal.segmentId.toLowerCase(),
              )
            : claimed === number;
        })
      );
    });
    if (!recovered) dropped.set(key, [...(dropped.get(key) ?? []), signal]);
  }
  return Array.from(dropped, ([key, signals]) => {
    const [first] = signals;
    const numbers = signals.map(({ text }) => String(Number.parseInt(text, 10)));
    const target = sections.find(({ title }) => sectionKey(title) === key);
    return {
      code: "UNREADABLE_STRUCTURE",
      severity: "blocking",
      ...(target ? { targetId: target.id } : {}),
      message:
        numbers.length > 1
          ? `Questions ${new Intl.ListFormat("en").format(numbers)} are printed in the paper but missing here. Add them, or confirm they are not questions.`
          : `Question ${numbers[0]} is printed in the paper but missing here. Add it, or confirm it is not a question.`,
      sourceReference: { documentId, segmentId: first!.segmentId },
      ...(first!.excerpt ? { evidenceText: first!.excerpt } : {}),
    };
  });
}

/**
 * Verifies source-to-candidate associations for AI-converted sections, top-level groups,
 * and subgroup stated totals.
 *
 * Key invariants enforced:
 * - PF062A-04: Descendant ownership is verified independently of printed-total ownership;
 *   in multi-question sections, every descendant alias must belong exclusively to the claimed
 *   question's `descendantSegmentIds` (shared descendant segments never qualify regardless of
 *   separate printed-total segments or equal aggregate marks).
 * - PF062A-05: Independently observed top-level/section/paper totals are reserved before
 *   evaluating provider claims; subgroup totals require independently observed unreserved
 *   subgroup total occurrences (`subgroupTotalOccurrences`) and may never reuse a parent total.
 * - Supplemental aliases never establish ownership. They also never cancel it: a question whose own
 *   label is native keeps its printed total when some of its parts cite AI-read text or a table.
 * - PF062A-06: Every provider-proposed group whose association cannot be reliably verified
 *   receives a targeted blocking `UNREADABLE_STRUCTURE` issue even when no printed total exists.
 */
export function verifyProviderGroupAssociations(
  sourceIndex: SourceStructureIndex,
  observations: Observations,
  sections: readonly ProviderConvertedSectionMeta[],
): VerifiedAssociationResult {
  const verifiedGroupLabels = new Map<string, number>();
  const verifiedGroupTotals = new Map<string, StatedMarkTotal[]>();
  const issues: ExamBlueprintExtractionIssue[] = [];
  const acceptedStatedTotalsById = new Map<string, StatedMarkTotal[]>();
  const acceptedStatedTotalLinksById = new Map<string, ProviderStatedTotalLink[]>();

  const hasObservedGroupTotals = observations.totals.some((total) => total.scope === "group");
  // A rule printed above the first section covers every section, so any of them may cite it.
  const paperRuleSegmentIds = new Set(
    [...observations.rules, ...observations.constraints]
      .filter(({ section }) => section === undefined)
      .flatMap(({ signal }) =>
        (signal.fragments ?? [signal]).map((part) => part.segmentId.toLowerCase()),
      ),
  );

  const candidateSectionKeyCounts = new Map<string | undefined, number>();
  for (const section of sections) {
    const key = sectionKey(section.title);
    candidateSectionKeyCounts.set(key, (candidateSectionKeyCounts.get(key) ?? 0) + 1);
  }

  const claimedGroupTotals = new Map<string, string>();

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
    const badAlias = section.evidenceAliases.find(
      (alias) =>
        !paperRuleSegmentIds.has(alias.segmentId.toLowerCase()) &&
        aliasBelongsExclusivelyToOtherSection(sourceIndex, alias, secKey),
    );
    const sectionOwned =
      keyCount === 1 &&
      !badAlias &&
      ((secKey !== undefined && sectionExistsInSource) ||
        (secKey === undefined && !sourceIndex.hasNamedSections && sections.length === 1));

    if (badAlias && secKey !== undefined && sectionExistsInSource) {
      blockIssue(
        section.id,
        "Verify this section. Some of it comes from a different section of the paper.",
        badAlias,
      );
    }

    const acceptedSectionTotals: StatedMarkTotal[] = [];
    const acceptedSectionTotalLinks: ProviderStatedTotalLink[] = [];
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
      acceptedSectionTotalLinks.push(totalLink);
    }
    if (acceptedSectionTotals.length > 0) {
      acceptedStatedTotalsById.set(section.id, acceptedSectionTotals);
      acceptedStatedTotalLinksById.set(section.id, acceptedSectionTotalLinks);
    }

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

      const allItemAliases: AliasResolutionLike[] = [
        ...(item.labelAlias ? [item.labelAlias] : []),
        ...item.evidenceAliases,
        ...item.descendantAliases,
      ];

      let flaggedCrossSection = false;
      if (sectionOwned) {
        const wrongSectionAlias = allItemAliases.find((alias) =>
          aliasBelongsExclusivelyToOtherSection(sourceIndex, alias, secKey),
        );
        if (wrongSectionAlias) {
          flaggedCrossSection = true;
          blockIssue(
            item.id,
            "Verify item association: cited evidence belongs to a different source section.",
            wrongSectionAlias,
          );
        }
      }

      if (item.kind !== "group") {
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
            "Verify this question. The label cited for it belongs to a different question.",
            item.labelAlias,
            item.labelExcerpt,
          );
        }
        continue;
      }

      // --- Top-level GROUP association verification (PF062A-04 & PF062A-06) ---
      let groupVerified = false;
      let verifiedSourceQ: SourceQuestionRecord | undefined;
      const nativeItemAliases = allItemAliases.filter((alias) => !alias.isSupplemental);
      const nativeDescendants = item.descendantAliases.filter((alias) => !alias.isSupplemental);
      const hasSupplementalInGroup = nativeItemAliases.length < allItemAliases.length;
      const hasSupplementalParts = nativeDescendants.length < item.descendantAliases.length;
      let groupIssueReported = flaggedCrossSection;

      if (
        sectionOwned &&
        parsedNum !== undefined &&
        claimedNumbers.get(parsedNum) === 1 &&
        sourceQ !== undefined &&
        sourceQ.occurrences === 1 &&
        (sourceQ.hasObservedChildren || hasSupplementalParts) &&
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

        const allAliasesInQuestionSpan =
          nativeItemAliases.length > 0 &&
          nativeItemAliases.every((alias) => {
            const segId = alias.segmentId.toLowerCase();
            return (
              sourceQ.memberSegmentIds.has(segId) &&
              !aliasBelongsExclusivelyToOtherSection(sourceIndex, alias, secKey) &&
              !aliasBelongsExclusivelyToOtherQuestion(sourceIndex, alias, secKey, parsedNum)
            );
          });

        const singleQuestionSection = sourceSection!.questions.size === 1;
        const descendantsOwned =
          item.descendantAliases.length > 0 &&
          nativeDescendants.every((alias) => {
            const segId = alias.segmentId.toLowerCase();
            // No native part was seen, so the span check above and a single owner have to do.
            if (!sourceQ.hasObservedChildren) {
              return sourceIndex.segmentQuestions.get(segId)?.size === 1;
            }
            if (singleQuestionSection) {
              return sourceQ.descendantSegmentIds.has(segId);
            }
            return descendantAliasHasExclusiveOwner(sourceIndex, sourceQ, segId);
          });

        if (
          labelMatchesSegment &&
          excerptConsistent &&
          allAliasesInQuestionSpan &&
          descendantsOwned
        ) {
          groupVerified = true;
          verifiedSourceQ = sourceQ;
          verifiedGroupLabels.set(item.id, parsedNum);
        } else if (
          !labelMatchesSegment ||
          !excerptConsistent ||
          allItemAliases.some((alias) =>
            aliasBelongsExclusivelyToOtherQuestion(sourceIndex, alias, secKey, parsedNum),
          )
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
          groupIssueReported = true;
        } else if (!descendantsOwned && !hasSupplementalInGroup) {
          const ambiguousDescendant = item.descendantAliases[0] ?? item.labelAlias;
          blockIssue(
            item.id,
            "Verify group structure: descendant evidence is shared or cannot unambiguously distinguish this group from sibling questions.",
            ambiguousDescendant,
          );
          groupIssueReported = true;
        }
      } else if (
        sectionOwned &&
        parsedNum !== undefined &&
        sourceQ !== undefined &&
        !sourceQ.hasObservedChildren &&
        !hasSupplementalParts
      ) {
        blockIssue(
          item.id,
          "Verify group structure: authoritative source observations show a leaf question without recognized subparts.",
          item.labelAlias ?? nativeAnchor,
          item.labelExcerpt,
        );
        groupIssueReported = true;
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
          "Verify this question and its parts. The label cited for it belongs to a different question.",
          item.labelAlias,
          item.labelExcerpt,
        );
        groupIssueReported = true;
      }

      if (!groupVerified && !hasSupplementalInGroup && !groupIssueReported) {
        blockIssue(
          item.id,
          "Verify group structure: source hierarchy and ownership could not be independently established.",
          nativeAnchor,
          item.labelAlias && !item.labelAlias.isSupplemental ? item.labelExcerpt : null,
        );
      }

      // --- Top-level GROUP statedTotals verification (anti-transfer & anti-duplication) ---
      const acceptedGroupTotals: StatedMarkTotal[] = [];
      const acceptedGroupTotalLinks: ProviderStatedTotalLink[] = [];
      for (const totalLink of item.statedTotals) {
        const segId = totalLink.alias.segmentId.toLowerCase();
        const totalOccurrenceKey = `${segId}::${totalLink.statedTotal.marksHundredths}::${totalLink.statedTotal.basis}`;
        const printedOnQuestion = verifiedSourceQ?.directTotals.has(
          `${segId}::${totalLink.statedTotal.marksHundredths}`,
        );
        // A total read from the image is judged with the rest of the supplemental evidence.
        if (
          groupVerified &&
          verifiedSourceQ &&
          !(totalLink.alias.isSupplemental && hasSupplementalInGroup)
        ) {
          if (
            totalLink.alias.isSupplemental ||
            (!verifiedSourceQ.hasObservedChildren && !printedOnQuestion) ||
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
          blockIssue(
            item.id,
            "Verify an unverified group total whose source ownership could not be established.",
            totalLink.alias,
            totalLink.excerpt,
          );
          continue;
        }
        const priorClaim = claimedGroupTotals.get(totalOccurrenceKey);
        if (!totalLink.allocationChecked && priorClaim && priorClaim !== item.id) {
          blockIssue(
            item.id,
            "Verify a printed total duplicated from another question group.",
            totalLink.alias,
            totalLink.excerpt,
          );
          blockIssue(
            priorClaim,
            "Verify a printed total claimed by multiple question groups.",
            totalLink.alias,
            totalLink.excerpt,
          );
          continue;
        }
        claimedGroupTotals.set(totalOccurrenceKey, item.id);
        acceptedGroupTotals.push(totalLink.statedTotal);
        acceptedGroupTotalLinks.push(totalLink);
      }
      if (acceptedGroupTotals.length > 0) {
        acceptedStatedTotalsById.set(item.id, acceptedGroupTotals);
        acceptedStatedTotalLinksById.set(item.id, acceptedGroupTotalLinks);
        const nativeTotals = acceptedGroupTotalLinks.filter(({ alias }) => !alias.isSupplemental);
        if (verifiedSourceQ && !verifiedSourceQ.hasObservedChildren && nativeTotals.length)
          verifiedGroupTotals.set(
            item.id,
            nativeTotals.map(({ statedTotal }) => statedTotal),
          );
      }

      // --- Level-2 SUBGROUP structural and printed-total ownership verification (PF062A-05 & PF062A-06) ---
      const claimedSubLabels = new Map<string, number>();
      for (const rawSubLabel of item.childPrintedLabels) {
        const parsedSub = parseLevel2SubpartLabel(rawSubLabel);
        if (parsedSub !== undefined) {
          claimedSubLabels.set(parsedSub, (claimedSubLabels.get(parsedSub) ?? 0) + 1);
        }
      }
      const claimedSubtotals = new Map<string, number>();
      const remainingSubpartTotalsByLabel = new Map<string, Map<string, number>>();
      if (verifiedSourceQ) {
        for (const [label, subRec] of verifiedSourceQ.level2Children) {
          remainingSubpartTotalsByLabel.set(label, new Map(subRec.totalOccurrences));
        }
      }
      // A native part keeps the total printed on its own label when its subparts cite
      // supplemental evidence. Each printed allocation can be claimed once.
      const claimPrintedSubtotal = (
        subGroup: ProviderConvertedSubGroupMeta,
        { alias, statedTotal }: ProviderStatedTotalLink,
      ): boolean => {
        const subLabel = parseLevel2SubpartLabel(subGroup.printedLabel);
        if (subLabel === undefined || claimedSubLabels.get(subLabel) !== 1) return false;
        const sourceSub = verifiedSourceQ?.level2Children.get(subLabel);
        if (
          sourceSub?.occurrences !== 1 ||
          !subGroup.evidenceAliases.some(
            ({ isSupplemental, segmentId }) =>
              !isSupplemental && sourceSub.labelSegmentIds.has(segmentId.toLowerCase()),
          )
        )
          return false;
        const key = `${alias.segmentId.toLowerCase()}::${statedTotal.marksHundredths}`;
        const used = `${subLabel}::${key}`;
        const claimed = claimedSubtotals.get(used) ?? 0;
        if (claimed >= (sourceSub.allocations.get(key) ?? 0)) return false;
        claimedSubtotals.set(used, claimed + 1);
        return true;
      };

      for (const subGroup of item.subGroups) {
        const subAliasesAll: AliasResolutionLike[] = [
          ...subGroup.evidenceAliases,
          ...subGroup.childAliases,
        ];
        const subHasSupplemental = subAliasesAll.some((alias) => alias.isSupplemental);
        const subNativeAnchor =
          subGroup.evidenceAliases.find((alias) => !alias.isSupplemental) ??
          subGroup.childAliases.find((alias) => !alias.isSupplemental) ??
          nativeAnchor;

        let subGroupVerified = false;
        let verifiedSourceSub: SourceSubpartRecord | undefined;

        if (groupVerified && verifiedSourceQ && !subHasSupplemental) {
          const subLabel = parseLevel2SubpartLabel(subGroup.printedLabel);
          const sourceSub =
            subLabel !== undefined ? verifiedSourceQ.level2Children.get(subLabel) : undefined;

          if (!verifiedSourceQ.hasObservedSubgroups) {
            blockIssue(
              subGroup.id,
              "Verify subgroup structure: authoritative source observations do not show third-level subparts under this question.",
              subNativeAnchor,
            );
          } else if (sourceSub !== undefined && !sourceSub.hasObservedLevel3Children) {
            blockIssue(
              subGroup.id,
              "Verify subgroup structure: authoritative source observations show a Level-2 leaf subpart without third-level subparts.",
              subNativeAnchor,
            );
          } else if (
            subLabel !== undefined &&
            claimedSubLabels.get(subLabel) === 1 &&
            sourceSub !== undefined &&
            sourceSub.occurrences === 1 &&
            sourceSub.hasObservedLevel3Children
          ) {
            const labelAnchored =
              subGroup.evidenceAliases.length > 0 &&
              subGroup.evidenceAliases.some(
                (alias) =>
                  !alias.isSupplemental &&
                  sourceSub.labelSegmentIds.has(alias.segmentId.toLowerCase()),
              );
            const allSubAliasesInSpan =
              subGroup.evidenceAliases.length > 0 &&
              subGroup.evidenceAliases.every((alias) => {
                if (alias.isSupplemental) return false;
                const segId = alias.segmentId.toLowerCase();
                return (
                  sourceSub.memberSegmentIds.has(segId) &&
                  !aliasBelongsExclusivelyToOtherSubpart(verifiedSourceQ, alias, subLabel)
                );
              });
            const childrenOwned =
              subGroup.childAliases.length > 0 &&
              subGroup.childAliases.every((alias) => {
                if (alias.isSupplemental) return false;
                return subpartChildAliasHasReliableOwner(
                  verifiedSourceQ,
                  sourceSub,
                  alias.segmentId.toLowerCase(),
                );
              });

            if (labelAnchored && allSubAliasesInSpan && childrenOwned) {
              subGroupVerified = true;
              verifiedSourceSub = sourceSub;
            } else {
              blockIssue(
                subGroup.id,
                "Verify subgroup structure: Level-2 subpart label or third-level child evidence is shared, foreign, or cannot be independently established.",
                subNativeAnchor,
              );
            }
          } else {
            blockIssue(
              subGroup.id,
              "Verify subgroup structure: Level-2 subpart identity could not be independently established.",
              subNativeAnchor,
            );
          }
        } else if (!subHasSupplemental) {
          blockIssue(
            subGroup.id,
            "Verify subgroup structure: parent question ownership could not be independently established.",
            subNativeAnchor,
          );
        }

        const acceptedSubTotals: StatedMarkTotal[] = [];
        const acceptedSubTotalLinks: ProviderStatedTotalLink[] = [];
        for (const totalLink of subGroup.statedTotals) {
          const segId = totalLink.alias.segmentId.toLowerCase();
          if (groupVerified && verifiedSourceQ && subGroupVerified && verifiedSourceSub) {
            const remaining = remainingSubpartTotalsByLabel.get(verifiedSourceSub.label);
            const localKey = `${segId}::${totalLink.statedTotal.marksHundredths}`;
            const available = remaining?.get(localKey) ?? 0;
            if (
              totalLink.alias.isSupplemental ||
              !verifiedSourceQ.memberSegmentIds.has(segId) ||
              aliasBelongsExclusivelyToOtherQuestion(
                sourceIndex,
                totalLink.alias,
                secKey,
                parsedNum!,
              ) ||
              !verifiedSourceSub.memberSegmentIds.has(segId) ||
              aliasBelongsExclusivelyToOtherSubpart(
                verifiedSourceQ,
                totalLink.alias,
                verifiedSourceSub.label,
              ) ||
              available <= 0
            ) {
              blockIssue(
                subGroup.id,
                "Verify a subgroup total: no independent unreserved subgroup total occurrence was observed for this Level-2 subpart at this source evidence.",
                totalLink.alias,
                totalLink.excerpt,
              );
              continue;
            }
            remaining!.set(localKey, available - 1);
            acceptedSubTotals.push(totalLink.statedTotal);
            acceptedSubTotalLinks.push(totalLink);
          } else if (totalLink.alias.isSupplemental) {
            const totalOccurrenceKey = `${segId}::${totalLink.statedTotal.marksHundredths}::${totalLink.statedTotal.basis}`;
            const priorClaim = claimedGroupTotals.get(totalOccurrenceKey);
            if (!totalLink.allocationChecked && priorClaim && priorClaim !== subGroup.id) {
              blockIssue(
                subGroup.id,
                "Verify a subgroup total duplicated from another group.",
                totalLink.alias,
                totalLink.excerpt,
              );
              continue;
            }
            claimedGroupTotals.set(totalOccurrenceKey, subGroup.id);
            acceptedSubTotals.push(totalLink.statedTotal);
            acceptedSubTotalLinks.push(totalLink);
          } else if (subHasSupplemental && claimPrintedSubtotal(subGroup, totalLink)) {
            acceptedSubTotals.push(totalLink.statedTotal);
            acceptedSubTotalLinks.push(totalLink);
          } else {
            blockIssue(
              subGroup.id,
              "Verify a subgroup total whose Level-2 subpart source ownership could not be independently established.",
              totalLink.alias,
              totalLink.excerpt,
            );
          }
        }
        if (acceptedSubTotals.length > 0) {
          acceptedStatedTotalsById.set(subGroup.id, acceptedSubTotals);
          acceptedStatedTotalLinksById.set(subGroup.id, acceptedSubTotalLinks);
        }
      }
    }
  }

  issues.push(...droppedQuestions(sourceIndex, sections));

  return {
    verifiedGroupLabels,
    verifiedGroupTotals,
    issues,
    acceptedStatedTotalsById,
    acceptedStatedTotalLinksById,
  };
}
