import { useState, useEffect, useRef } from "react";
import {
  Check,
  WandSparkles,
  Shuffle,
  ArrowUp,
  ArrowDown,
  MessageSquareText,
  ListMinus,
  Lightbulb,
  Image,
  type LucideIcon,
} from "lucide-react";
import {
  draftDoc,
  getWorkspace,
  useWorkspace,
  setReview,
  type ProposalItem,
} from "../store/workspace";
import type { UsedTopic } from "./instructions";
import { Button, TextArea } from "./Controls";
import { Popover } from "./Overlays";

const questionActions = [
  ["Different question", Shuffle],
  ["Make it harder", ArrowUp],
  ["Make it easier", ArrowDown],
  ["Reword more clearly", MessageSquareText],
] as const;
const slideActions = [
  ["Shorten", ListMinus],
  ["Add an example", Lightbulb],
  ["Simplify language", MessageSquareText],
  ["Turn into a diagram", Image],
] as const;
export type QuestionAction = (typeof questionActions)[number][0];
export type SlideAction = (typeof slideActions)[number][0];

type Props = { busy: boolean } & (
  | { slide?: false; run: (action: QuestionAction, hint: string) => void | string | UsedTopic }
  | {
      slide: true;
      canTurnIntoDiagram: boolean;
      run: (action: SlideAction, hint: string) => void | string | UsedTopic;
    }
);
export function RewriteButton(props: Props) {
  const label = props.slide ? "Refine" : "Rewrite";
  return (
    <Popover
      label={label}
      align="end"
      className="w-80"
      trigger={
        <Button
          title={label}
          aria-label={label}
          disabled={props.busy}
          variant="ghost"
          compact={!props.slide}
          className={props.slide ? "max-lg:w-11 max-lg:p-0" : ""}
        >
          <WandSparkles />
          <span className={props.slide ? "max-lg:hidden" : ""}>{label}</span>
        </Button>
      }
    >
      {(close) =>
        props.slide ? (
          <Actions
            label={label}
            actions={
              props.canTurnIntoDiagram
                ? slideActions
                : slideActions.filter(([action]) => action !== "Turn into a diagram")
            }
            custom="Simplify language"
            run={props.run}
            close={close}
          />
        ) : (
          <Actions
            label={label}
            actions={questionActions}
            custom="Reword more clearly"
            run={props.run}
            close={close}
          />
        )
      }
    </Popover>
  );
}
function Actions<T extends string>({
  actions,
  label,
  custom,
  run,
  close,
}: {
  actions: readonly (readonly [T, LucideIcon])[];
  label: string;
  custom: T;
  run: (action: T, hint: string) => void | string | UsedTopic;
  close: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | UsedTopic>("");
  function submit(action: T, hint: string) {
    const message = run(action, hint);
    if (message) setError(message);
    else close();
  }
  return (
    <>
      <div className="grid">
        {actions.map(([name, Icon]) => (
          <Button
            key={name}
            className="justify-start"
            variant="ghost"
            onClick={() => {
              submit(name, "");
            }}
          >
            <Icon />
            {name}
          </Button>
        ))}
      </div>
      <form
        className="mt-2 grid gap-3 border-t border-ed-line pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) {
            submit(custom, text.trim());
          }
        }}
      >
        <TextArea
          rows={1}
          className="field-sizing-content max-h-[calc(3lh+14px)] resize-none"
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          label="Or describe the change"
          placeholder={
            label === "Refine" ? "Add a practical example" : "Ask students to show their working"
          }
          value={text}
          onChange={(e) => {
            setError("");
            setText(e.target.value);
          }}
        />
        {error && (
          <p role="alert" className="text-[13px] text-ed-warn wrap-anywhere">
            {typeof error === "string" ? (
              error
            ) : (
              <>
                {error.message}
                {error.links.map(({ id, number }) => (
                  <a
                    key={id}
                    href={"#" + id}
                    className="mt-1 block text-ed-accent underline"
                    onClick={(event) => {
                      event.preventDefault();
                      close();
                      const question = document.getElementById(id);
                      question
                        ?.querySelector<HTMLElement>("[contenteditable=true]")
                        ?.focus({ preventScroll: true });
                      question?.scrollIntoView?.({ block: "center" });
                    }}
                  >
                    Question {number}
                  </a>
                ))}
              </>
            )}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={!text.trim()}>
          {label}
        </Button>
      </form>
    </>
  );
}

export function useProposal<T extends ProposalItem>(
  docId: string,
  original: T | undefined,
  commit: (next: T) => void,
  changeKept?: (recipe: (item: T) => void, key?: string) => void,
) {
  const state = useWorkspace();
  const reviews = state.reviews?.[docId];
  const review = original && reviews?.[original.id];
  const proposal = review?.pending;
  const kept = useRef<string[] | undefined>(undefined);
  const [writing, setWriting] = useState<string>();
  const busy = !!proposal && writing === original?.id;
  useEffect(() => {
    if (!writing) return;
    const timer = setTimeout(() => setWriting(undefined), 1400);
    return () => clearTimeout(timer);
  }, [writing]);
  function start(next: T, label: string, reset = false) {
    const seen = new Set(reset ? [] : review?.seen);
    if (original?.origin) seen.add(original.origin);
    if (next.origin) seen.add(next.origin);
    setReview(docId, next.id, { pending: { item: next, label }, seen: [...seen] });
    setWriting(next.id);
  }
  function suggest(make: (previous: ReadonlySet<string>) => T, label: string) {
    // Other questions reserve an alternative only while the proposal is open.
    const reserved = new Set<string>();
    const doc = draftDoc(state, docId);
    const questions =
      doc?.kind === "exam"
        ? doc.sections.flatMap((s) => s.questions)
        : doc?.kind === "quiz"
          ? doc.questions
          : [];
    for (const q of questions) {
      const origin = reviews?.[q.id]?.pending?.item.origin;
      if (origin && q.id !== original?.id) reserved.add(origin);
    }
    let next = make(new Set([...reserved, ...(review?.seen ?? [])]));
    const reset = next === original && !!review?.seen.length;
    if (reset) next = make(reserved);
    if (next === original) return false;
    start(next, label, reset);
    return true;
  }
  function edit(next: T, key?: string) {
    if (review && proposal)
      setReview(docId, next.id, { ...review, pending: { ...proposal, item: next } }, key);
  }
  function changeProposal(recipe: (item: T) => void, key?: string) {
    if (!original) return;
    const current = getWorkspace().reviews?.[docId]?.[original.id];
    // A toast can outlive its render, or even the proposal it belonged to.
    // Each suggestion creates a fresh seen list, retained across edits and Keep.
    if (!current || current.seen !== review?.seen) return;
    if (!current.pending) {
      if (kept.current === current.seen) changeKept?.(recipe, key);
      return;
    }
    const item = structuredClone(current.pending.item as T);
    recipe(item);
    if (JSON.stringify(item) !== JSON.stringify(current.pending.item))
      setReview(docId, original.id, { ...current, pending: { ...current.pending, item } }, key);
  }
  function clear() {
    if (original && review) setReview(docId, original.id, { seen: review.seen });
  }
  const value = proposal?.item as T | undefined;
  const bar = (noun: string, spacing = "", compactLabel?: string) =>
    proposal ? (
      <div
        role="status"
        className={
          "ed-enter flex items-center gap-1 rounded-ed-control bg-ed-accent-soft font-sans text-[13px] leading-tight font-normal text-ed-accent " +
          (compactLabel ? "px-1 " : "mb-3 min-h-12 px-2 py-1.5 ") +
          spacing
        }
      >
        <span className={compactLabel ? "mr-1 max-sm:text-xs" : "mr-auto"}>
          {busy ? (
            noun === "slide" ? (
              "Refining slide…"
            ) : (
              "Rewriting question…"
            )
          ) : compactLabel ? (
            <>
              <span className="max-sm:hidden">{proposal.label}</span>
              <span className="sm:hidden">{compactLabel}</span>
            </>
          ) : (
            proposal.label
          )}
        </span>
        {!busy && (
          <>
            <Button
              compact
              variant="ghost"
              className={"shrink-0 whitespace-nowrap" + (compactLabel ? " max-sm:px-1" : "")}
              onClick={clear}
            >
              Revert
            </Button>
            <Button
              compact
              variant="primary"
              className={"shrink-0 whitespace-nowrap" + (compactLabel ? " max-sm:px-1" : "")}
              onClick={() => {
                if (value) {
                  kept.current = review?.seen;
                  commit(value);
                }
                clear();
              }}
            >
              <Check className={compactLabel ? "max-sm:hidden" : undefined} />
              Keep
            </Button>
          </>
        )}
      </div>
    ) : null;
  return { busy, start, suggest, bar, value, edit, changeProposal, label: proposal?.label };
}
