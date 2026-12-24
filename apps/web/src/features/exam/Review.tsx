import { useState, type ReactNode } from "react";
import {
  EXAM_BLUEPRINT_DRAFT_LIMITS as limits,
  SaveExamBlueprintDraftRequestSchema,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  evaluateExamBlueprintFindingReview,
  type ExamBlueprintDraftDetailResponse as Detail,
} from "@paperforge/shared";
import {
  Button,
  Select,
  TextField,
  TextArea,
  IconButton,
  useEntryState,
} from "../../components/studio";
import { count as describeCount } from "../../components/studio/documents";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { formatMarks } from "../../lib/workspace";
import { Levels } from "./Plan";
import {
  addChildToDraftGroup,
  addDraftSection,
  createEmptyLeaf,
  evaluateWorkingDraft,
  moveDraftGroupChild,
  moveDraftSection,
  moveDraftSectionItem,
  removeDraftNode,
  removeDraftSection,
  serializeReviewDecisionsForSave,
  serializeWorkingDraftForSave,
  splitDraftLeafIntoGroup,
  toLocalReviewDecisionsMap,
  updateDraftGroupGuidance,
  updateDraftLeaf,
  updateDraftSection,
  DIFFICULTY_LEVEL_OPTIONS,
  type DraftItem,
  type BlueprintWorkingDraft,
  type LocalReviewDecision,
  type WorkingDraftEvaluation,
} from "./blueprint-draft";

function savedChanges(raw: string) {
  try {
    return SaveExamBlueprintDraftRequestSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}
export function useReview(detail: Detail, title: string) {
  const { draft: record } = detail;
  const [raw, setRaw] = useEntryState("review-" + record.id + "-" + record.revision, "");
  const edits = raw ? savedChanges(raw) : undefined;
  const draft = {
    ...(edits?.workingDraft ?? record.workingDraft),
    title,
  };
  const evaluation = evaluateWorkingDraft(draft, record.originalCandidate);
  const decisions: Map<string, LocalReviewDecision> = edits
    ? new Map(edits.reviewDecisions.map((d) => [d.findingKey, d]))
    : toLocalReviewDecisionsMap(record.reviewDecisions);
  const dirty = !!raw || title !== record.workingDraft.title;
  const [notice, setNotice] = useState("");
  function input(next: BlueprintWorkingDraft, values = decisions) {
    return {
      expectedRevision: record.revision,
      workingDraft: serializeWorkingDraftForSave(next),
      reviewDecisions: serializeReviewDecisionsForSave(values),
    };
  }
  function change(next: BlueprintWorkingDraft, values = decisions) {
    const data = input(next, values);
    if (!SaveExamBlueprintDraftRequestSchema.safeParse(data).success) {
      setNotice("This plan is too large. Shorten the text or remove a question.");
      return;
    }
    setNotice("");
    setRaw(
      JSON.stringify({
        ...data,
        reviewDecisions: [...values.values()].map(
          ({ findingKey, status, note, contextFingerprint }) => ({
            findingKey,
            status,
            note,
            contextFingerprint,
          }),
        ),
      }),
    );
  }
  const saveInput = input(draft);
  const findings = record.originalCandidate.extractionIssues.map((issue, i) => {
    const findingKey = computeExamBlueprintFindingKey(issue, i);
    const currentFingerprint = computeExamBlueprintFindingContextFingerprint(
      saveInput.workingDraft,
      issue.targetId,
      issue.resolution === "enter-mark" && issue.targetId
        ? evaluation.markReviews.get(issue.targetId.toLowerCase())?.totalContext
        : undefined,
    );
    const decision = decisions.get(findingKey);
    const review = evaluateExamBlueprintFindingReview(
      issue,
      currentFingerprint,
      decision,
      evaluation.markReviews,
    );
    return { issue, findingKey, currentFingerprint, decision, review };
  });
  return {
    draft,
    evaluation,
    decisions,
    dirty,
    change,
    notice,
    input: saveInput,
    detail,
    findings,
  };
}
export type ReviewState = ReturnType<typeof useReview>;
function Tools({
  name,
  index,
  length,
  move,
  remove,
}: {
  name: string;
  index: number;
  length: number;
  move: (delta: -1 | 1) => void;
  remove: () => void;
}) {
  return (
    <div className="ml-auto flex">
      <IconButton compact label={"Move " + name + " up"} disabled={!index} onClick={() => move(-1)}>
        <ArrowUp />
      </IconButton>
      <IconButton
        compact
        label={"Move " + name + " down"}
        disabled={index === length - 1}
        onClick={() => move(1)}
      >
        <ArrowDown />
      </IconButton>
      <IconButton compact label={"Remove " + name} onClick={remove}>
        <Trash2 />
      </IconButton>
    </div>
  );
}
function Difficulty({
  value,
  onChange,
  name,
}: {
  value?: string;
  onChange: (value: BlueprintWorkingDraft["targetDifficulty"]) => void;
  name: string;
}) {
  return (
    <Select
      label={name + " difficulty"}
      value={value ?? ""}
      onChange={(e) =>
        onChange(DIFFICULTY_LEVEL_OPTIONS.find((x) => x.value === e.target.value)?.value)
      }
    >
      <option value="">Any difficulty</option>
      {DIFFICULTY_LEVEL_OPTIONS.map((x) => (
        <option key={x.value} value={x.value}>
          {x.label}
        </option>
      ))}
    </Select>
  );
}
function Stated({ evaluation, id }: { evaluation: WorkingDraftEvaluation; id: string }) {
  return evaluation.statedTotalChecksByOwnerId
    .get(id.toLowerCase())
    ?.map(({ detail, status }, i) => (
      <p key={i} className={status === "disagrees" ? "text-ed-warn" : "text-ed-ink-2"}>
        {detail}
      </p>
    ));
}
export function Structure({ state }: { state: ReviewState }) {
  const { draft, evaluation, change, notice } = state;
  function items(list: readonly DraftItem[], sid: string, parent?: string, depth = 0): ReactNode {
    return list.map((item, index) => {
      const id = item.id;
      const name = evaluation.labelsById.get(id.toLowerCase())!.fullLabel;
      return (
        <div key={id} className="grid min-w-0 gap-2 border-l-2 border-ed-line pl-2 sm:pl-4">
          <div className="flex flex-wrap items-center gap-2">
            <b>{name}</b>
            <Tools
              name={name}
              index={index}
              length={list.length}
              move={(d) =>
                change(
                  parent
                    ? moveDraftGroupChild(draft, sid, parent, index, d)
                    : moveDraftSectionItem(draft, sid, index, d),
                )
              }
              remove={() => change(removeDraftNode(draft, sid, id))}
            />
          </div>
          <Stated evaluation={evaluation} id={id} />
          {item.kind === "group" ? (
            <>
              <TextField
                label="Group guidance"
                value={item.guidance}
                onChange={(e) => change(updateDraftGroupGuidance(draft, sid, id, e.target.value))}
              />
              {items(item.children, sid, id, depth + 1)}
              <Button
                compact
                onClick={() => change(addChildToDraftGroup(draft, sid, id, "question"))}
              >
                Add part
              </Button>
            </>
          ) : (
            <>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-[6rem_1fr_1fr]">
                <TextField
                  label="Marks"
                  aria-label={name + " marks"}
                  inputMode="decimal"
                  value={item.rawMarks}
                  onChange={(e) =>
                    change(
                      updateDraftLeaf(draft, sid, id, (x) => ({ ...x, rawMarks: e.target.value })),
                    )
                  }
                />
                <Levels
                  name={name}
                  level={item.cognitiveLevel}
                  difficulty={item.difficulty}
                  change={(level, difficulty) =>
                    change(
                      updateDraftLeaf(draft, sid, id, (x) => ({
                        ...x,
                        cognitiveLevel: level,
                        difficulty: difficulty === "balanced" ? undefined : difficulty,
                      })),
                    )
                  }
                />
              </div>
              <TextField
                label="Question guidance"
                aria-label={name + " guidance"}
                value={item.guidance}
                onChange={(e) =>
                  change(
                    updateDraftLeaf(draft, sid, id, (x) => ({ ...x, guidance: e.target.value })),
                  )
                }
              />
              {depth < 2 && (
                <Button
                  compact
                  variant="ghost"
                  className="justify-self-start"
                  onClick={() => change(splitDraftLeafIntoGroup(draft, sid, id))}
                >
                  Split into parts
                </Button>
              )}
            </>
          )}
        </div>
      );
    });
  }
  return (
    <div className="grid min-w-0 gap-4 text-sm">
      <Difficulty
        name="Paper"
        value={draft.targetDifficulty}
        onChange={(targetDifficulty) => change({ ...draft, targetDifficulty })}
      />
      <Stated evaluation={evaluation} id={draft.id} />
      {draft.sections.map((s, i) => {
        const patch = (fields: Partial<typeof s>) =>
          change(updateDraftSection(draft, s.id, (x) => ({ ...x, ...fields })));
        return (
          <div key={s.id} className="grid min-w-0 gap-3 border-t border-ed-line pt-3">
            <div className="flex items-center gap-2">
              <TextField
                label={"Section " + (i + 1) + " name"}
                value={s.title}
                onChange={(e) => patch({ title: e.target.value })}
              />
              <Tools
                name={"section " + (i + 1)}
                index={i}
                length={draft.sections.length}
                move={(d) => change(moveDraftSection(draft, i, d))}
                remove={() => change(removeDraftSection(draft, s.id))}
              />
            </div>
            <Stated evaluation={evaluation} id={s.id} />
            <TextArea
              label="Instructions"
              rows={2}
              value={s.instructions}
              onChange={(e) => patch({ instructions: e.target.value })}
            />
            <div className="grid grid-cols-2 gap-2">
              <Select
                label="Answering rule"
                value={s.policyMode}
                onChange={(e) =>
                  patch({ policyMode: e.target.value === "choose" ? "choose" : "all" })
                }
              >
                {s.policyMode === "unset" && <option value="unset">Choose a rule</option>}
                <option value="all">Answer all</option>
                <option value="choose">Answer any</option>
              </Select>
              <Difficulty
                name="Section"
                value={s.targetDifficulty}
                onChange={(targetDifficulty) => patch({ targetDifficulty })}
              />
              {s.policyMode === "choose" && (
                <TextField
                  label="Questions to answer"
                  inputMode="numeric"
                  value={s.rawRequiredCount}
                  onChange={(e) => patch({ rawRequiredCount: e.target.value })}
                />
              )}
            </div>
            {items(s.items, s.id)}
            <Button compact onClick={() => patch({ items: [...s.items, createEmptyLeaf()] })}>
              Add question
            </Button>
          </div>
        );
      })}
      <Button onClick={() => change(addDraftSection(draft))}>Add section</Button>
      {notice && <p role="alert">{notice}</p>}
      {evaluation.draftIssues.map((x) => (
        <p key={x.id} className="text-ed-warn">
          {x.message}
        </p>
      ))}
    </div>
  );
}
export function Findings({ state }: { state: ReviewState }) {
  const { draft, change, detail, decisions, evaluation, dirty, findings } = state;
  const required = findings.filter(({ issue }) => issue.severity === "blocking");
  const reviewed = required.filter(
    ({ review }) => review === "reviewed" || review === "mark-entered",
  );
  return (
    <div className="grid gap-3 text-sm wrap-anywhere">
      {required.length > 0 && (
        <p role="status">
          {reviewed.length} of {describeCount(required.length, "required check")} complete
        </p>
      )}
      {findings.map(({ issue, findingKey, currentFingerprint, decision, review }) => {
        const blocking = issue.severity === "blocking";
        const markEntry = review === "mark-entered" || review === "mark-needed";
        const status = {
          "mark-entered": "Mark entered",
          "mark-needed": "Enter a mark",
          reviewed: "Reviewed",
          outdated: "Review again after changes",
          open: blocking ? "Needs review" : "Check this",
        }[review];
        const target =
          issue.targetId && evaluation.labelsById.get(issue.targetId.toLowerCase())?.fullLabel;
        function record(note: string) {
          const next = new Map(decisions);
          if (!note) next.delete(findingKey);
          else
            next.set(findingKey, {
              findingKey,
              status: blocking ? "resolved" : "acknowledged",
              contextFingerprint: currentFingerprint,
              note,
            });
          change(draft, next);
        }
        return (
          <div
            key={findingKey}
            className={
              "grid gap-2 rounded-ed-control p-3 " +
              (review === "mark-entered" ? "bg-ed-surface" : "bg-ed-warn-soft")
            }
          >
            <b>
              {target} {status}
            </b>
            <p>{issue.message}</p>
            {issue.resolution === "enter-mark" &&
              issue.targetId &&
              evaluation.markReviews.get(issue.targetId.toLowerCase())?.conflicts.map((id) => {
                const owner = evaluation.labelsById.get(id);
                return (
                  <p key={id}>
                    {owner
                      ? "The marks do not add up to the printed total for " + owner.fullLabel + "."
                      : "The original printed total can no longer be checked."}{" "}
                    Check the marks or explain the difference below.
                  </p>
                );
              })}
            {issue.evidenceText && <blockquote>“{issue.evidenceText}”</blockquote>}
            {(!markEntry || decision) && (
              <TextField
                label={
                  blocking
                    ? "How did you resolve this? (at least 3 characters)"
                    : "Review note (optional)"
                }
                value={decision?.note ?? ""}
                maxLength={limits.maxReviewNoteLength}
                onChange={(e) => record(e.target.value)}
              />
            )}
            {review === "outdated" && decision && (
              <Button compact onClick={() => record(decision.note)}>
                Confirm note still applies
              </Button>
            )}
          </div>
        );
      })}
      {!dirty &&
        !detail.eligibility.isCurrentRevisionConfirmed &&
        detail.eligibility.blockers.map((x, i) => (
          <p className="text-ed-warn" key={i}>
            {x.message}
          </p>
        ))}
    </div>
  );
}
export function ReviewPreview({ state }: { state: ReviewState }) {
  const { draft, evaluation } = state;
  return (
    <>
      {draft.sections.map((s) => (
        <div className="my-4 border-t pt-2" key={s.id}>
          <b>{s.title}</b>
          <p>
            {describeCount(s.items.length, "question")} ·{" "}
            {s.policyMode === "choose"
              ? "Answer " + s.rawRequiredCount
              : s.policyMode === "all"
                ? "Answer all"
                : "Choose a rule"}
          </p>
        </div>
      ))}
      <p>{describeCount(evaluation.counts.leaves, "graded question")}</p>
      {evaluation.canonicalMarks && (
        <p>{formatMarks(evaluation.canonicalMarks.requiredMarksHundredths)} marks</p>
      )}
    </>
  );
}
