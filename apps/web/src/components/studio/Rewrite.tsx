import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { WandSparkles } from "lucide-react";
import { QuestionRewriteRequestSchema, type QuestionRewriteRequest } from "@paperforge/shared";
import {
  saveDoc,
  sameValue,
  beginRewrite,
  errorMessage,
  getWorkspace,
  useWorkspace,
  setReview,
  draftDoc,
  itemsById,
  toast,
  type ProposalItem,
  type ExamLeaf,
  type QuizQuestionDoc,
} from "../../lib/workspace";
import { Button } from "./Controls";
import { Citation } from "./Citation";
import { capitalize } from "./format";
import { ItemPill, ItemStrip, type ReviewView } from "./ItemReview";
import { RewritePopover, type Labels } from "./RewritePopover";

export function useProposal<T extends ProposalItem>(
  docId: string,
  original: T | undefined,
  commit: (next: T) => void,
) {
  const state = useWorkspace();
  const itemId = original?.id;
  const review = itemId ? state.reviews[docId]?.[itemId] : undefined;
  const proposal = review?.pending;
  const value = proposal?.item as T | undefined;
  const busy = !!itemId && !!state.rewrites[docId]?.[itemId];
  const [startedAt, setStartedAt] = useState(0);
  const [originalToken, compare] = useState<string>();
  const view: ReviewView =
    proposal && review?.token && originalToken === review.token ? "original" : "suggested";
  const setView = (next: ReviewView) => compare(next === "original" ? review?.token : undefined);
  type Run = (signal: AbortSignal) => Promise<T>;
  const [failure, setFailure] = useState<{
    key: string;
    error: string;
    run: Run;
    label: string;
    original: T;
  }>();
  const key = state.userId + ":" + docId + ":" + itemId;
  const error = failure?.key === key ? failure.error : "";
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [itemId, docId, state.userId]);

  function cancel() {
    current.current?.abort();
    current.current = null;
    setFailure(undefined);
  }
  async function suggest(run: Run, label = "Suggested change") {
    if (!original || !itemId || current.current || getWorkspace().reviews[docId]?.[itemId]?.pending)
      return false;
    const request = beginRewrite(docId, itemId);
    if (!request) return false;
    const { controller, finish } = request;
    current.current = controller;
    setStartedAt(Date.now());
    setFailure(undefined);
    try {
      const next = await run(controller.signal);
      if (controller.signal.aborted || getWorkspace().userId !== state.userId) return false;
      if (next.id !== itemId) throw new Error("The suggestion belongs to a different item.");
      setReview(docId, itemId, { pending: { item: next, label }, token: crypto.randomUUID() });
      return true;
    } catch (e) {
      if (!controller.signal.aborted)
        setFailure({ key, error: errorMessage(e), run, label, original });
      return false;
    } finally {
      finish();
      if (current.current === controller) current.current = null;
    }
  }
  function edit(next: T, key?: string) {
    if (
      review &&
      proposal &&
      view === "suggested" &&
      getWorkspace().reviews[docId]?.[next.id] === review
    )
      setReview(docId, next.id, { ...review, pending: { ...proposal, item: next } }, key);
  }
  function keep() {
    const latest = getWorkspace();
    if (
      !value ||
      latest.saving[docId] ||
      latest.rewrites[docId]?.[value.id] ||
      latest.reviews[docId]?.[value.id] !== review
    )
      return;
    commit(value);
    setReview(docId, value.id, {});
    void saveDoc(docId);
  }
  function revert() {
    if (!itemId || !review?.pending || getWorkspace().reviews[docId]?.[itemId] !== review) return;
    // Only this exact dismissal can be undone, even if a newer rewrite was also reverted.
    const dismissed = {};
    setReview(docId, itemId, dismissed);
    toast(
      "Rewrite reverted",
      () => {
        const latest = getWorkspace();
        const doc = draftDoc(latest, docId);
        if (
          latest.userId !== state.userId ||
          latest.reviews[docId]?.[itemId] !== dismissed ||
          latest.rewrites[docId]?.[itemId] ||
          !doc ||
          latest.historyKeys[docId] !== state.historyKeys[docId] ||
          !sameValue(itemsById(doc).get(itemId), original)
        )
          return;
        setReview(docId, itemId, { ...review, token: crypto.randomUUID() });
      },
      "Undo",
      8000,
      state.historyKeys[docId],
    );
  }
  const phase: "writing" | "review" | "error" | "rest" = busy
    ? "writing"
    : proposal
      ? "review"
      : error
        ? "error"
        : "rest";
  return {
    phase,
    startedAt,
    view,
    setView,
    error,
    cancel,
    suggest,
    value,
    edit,
    keep,
    revert,
    keepDisabled: !!state.saving[docId] || busy,
    retry:
      failure && error && sameValue(failure.original, original)
        ? () => void suggest(failure.run, failure.label)
        : undefined,
    dismiss: () => setFailure(undefined),
  };
}

type Proposal<T extends ProposalItem> = ReturnType<typeof useProposal<T>>;
export function ProposalPill<T extends ProposalItem>({
  proposal: p,
  children,
}: {
  proposal: Proposal<T>;
  children: ReactNode;
}) {
  switch (p.phase) {
    case "writing":
      return <ItemPill phase="writing" startedAt={p.startedAt} onCancel={p.cancel} />;
    case "review":
      return (
        <ItemPill
          phase="review"
          view={p.view}
          onView={p.setView}
          onRevert={p.revert}
          onKeep={p.keep}
          keepDisabled={p.keepDisabled}
        />
      );
    case "error":
      return <ItemPill phase="error" message={p.error} onRetry={p.retry} onDismiss={p.dismiss} />;
    case "rest":
      return <ItemPill phase="rest" trigger={children} />;
  }
}

export function QuestionStrip<T extends ExamLeaf | QuizQuestionDoc>({
  original,
  proposal,
  active,
  commit,
  rewrite,
}: {
  original: T;
  proposal: Proposal<T>;
  active: boolean;
  commit: (next: T) => void;
  rewrite: (input: QuestionRewriteRequest, signal: AbortSignal) => Promise<T>;
}) {
  const displayed = proposal.view === "original" ? original : (proposal.value ?? original);
  return (
    <ItemStrip
      visible={active}
      sources={<Citation references={displayed.sourceReferences} />}
      pill={
        <ProposalPill proposal={proposal}>
          <RewritePopover
            current={original}
            trigger={
              <Button variant="ghost" className="text-ed-accent">
                <WandSparkles />
                Rewrite
              </Button>
            }
            maxLength={QuestionRewriteRequestSchema.shape.instruction.maxLength!}
            saveLabels={(labels) => {
              const next = { ...original };
              if (labels.difficulty) next.difficulty = labels.difficulty;
              else delete next.difficulty;
              if (labels.cognitiveLevel) next.cognitiveLevel = labels.cognitiveLevel;
              else delete next.cognitiveLevel;
              commit(next);
            }}
            run={({ label, instruction, target, clear }) => {
              void proposal.suggest(async (signal) => {
                const next = await rewrite(
                  {
                    instruction,
                    targetDifficulty: target?.difficulty,
                    targetCognitiveLevel: target?.cognitiveLevel,
                  },
                  signal,
                );
                for (const field of clear ?? []) delete next[field];
                return next;
              }, label);
            }}
          />
        </ProposalPill>
      }
    />
  );
}

const labelFields = [
  ["difficulty", "Difficulty"],
  ["cognitiveLevel", "Cognitive level"],
] as const;

export function QuestionLabels({ current, previous }: { current: Labels; previous?: Labels }) {
  const fields = labelFields.filter(([field]) => current[field] || previous?.[field]);
  if (!fields.length) return null;

  return (
    <div className="relative mt-1 text-right font-sans text-[12.5px] leading-snug text-ed-ink-3 print:hidden [.ed-original_&]:text-ed-ink-2">
      {fields.map(([field, label]) => {
        const after = capitalize(current[field] ?? "any");
        if (previous && previous[field] !== current[field]) {
          const before = capitalize(previous[field] ?? "any");
          return (
            <p key={field}>
              <span aria-hidden="true">
                {before} → {after}
              </span>
              <span className="sr-only">
                {label}: {before} to {after}
              </span>
            </p>
          );
        }
        return (
          <p key={field}>
            <span className="sr-only">{label}: </span>
            {after}
          </p>
        );
      })}
    </div>
  );
}

export function SuggestionWaiting() {
  return (
    <WandSparkles
      role="img"
      aria-label="Suggestion waiting"
      size={15}
      className="shrink-0 text-ed-accent"
    />
  );
}
