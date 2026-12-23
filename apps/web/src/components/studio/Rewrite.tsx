import { useState, useLayoutEffect, useRef } from "react";
import {
  Check,
  WandSparkles,
  Shuffle,
  ArrowUp,
  ArrowDown,
  MessageSquareText,
  ListMinus,
  Lightbulb,
  type LucideIcon,
} from "lucide-react";
import {
  saveDoc,
  beginRewrite,
  errorMessage,
  getWorkspace,
  useWorkspace,
  setReview,
  type ProposalItem,
} from "../../lib/workspace";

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
] as const;
export type QuestionAction = (typeof questionActions)[number][0];
export type SlideAction = (typeof slideActions)[number][0];

type Props = { busy: boolean } & (
  | { slide?: false; run: (action: QuestionAction, hint: string) => void | string }
  | {
      slide: true;

      run: (action: SlideAction, hint: string) => void | string;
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
            actions={slideActions}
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
  run: (action: T, hint: string) => void | string;
  close: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>("");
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
            {error}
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
  const kept = useRef<string | undefined>(undefined);
  const [failure, setFailure] = useState<{ key: string; error: string }>();
  const key = docId + ":" + original?.id;
  const busy = !!original && !!state.rewrites[docId]?.[original.id];
  const error = failure?.key === key ? failure.error : "";
  const current = useRef<AbortController | null>(null);
  const itemId = original?.id;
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
  function start(next: T, label: string) {
    if (!original || next.id !== original.id)
      throw new Error("The suggestion belongs to a different item.");
    setReview(docId, next.id, { pending: { item: next, label }, token: crypto.randomUUID() });
  }
  async function suggest(run: (signal: AbortSignal) => Promise<T>, label = "Suggested change") {
    if (!original || current.current) return false;
    const request = beginRewrite(docId, original.id);
    if (!request) return false;
    const { controller, finish } = request;
    current.current = controller;
    setFailure(undefined);
    try {
      const next = await run(controller.signal);
      if (controller.signal.aborted || getWorkspace().userId !== state.userId) return false;
      start(next, label);
      return true;
    } catch (e) {
      if (!controller.signal.aborted) setFailure({ key, error: errorMessage(e) });
      return false;
    } finally {
      finish();
      if (current.current === controller) current.current = null;
    }
  }
  function edit(next: T, key?: string) {
    if (review && proposal)
      setReview(docId, next.id, { ...review, pending: { ...proposal, item: next } }, key);
  }
  function changeProposal(recipe: (item: T) => void, key?: string) {
    if (!original) return;
    const current = getWorkspace().reviews?.[docId]?.[original.id];
    // A toast can outlive its render, or even the proposal it belonged to.
    // Each suggestion creates a fresh token, retained across edits and Keep.
    if (!current || current.token !== review?.token) return;
    if (!current.pending) {
      if (kept.current === current.token) changeKept?.(recipe, key);
      return;
    }
    const item = structuredClone(current.pending.item as T);
    recipe(item);
    if (JSON.stringify(item) !== JSON.stringify(current.pending.item))
      setReview(docId, original.id, { ...current, pending: { ...current.pending, item } }, key);
  }
  function clear() {
    if (original && review) setReview(docId, original.id, { token: review.token });
  }
  const value = proposal?.item as T | undefined;
  const bar = (noun: string, spacing = "", compactLabel?: string) =>
    busy ? (
      <div role="status">
        {noun === "slide" ? "Refining slide…" : "Rewriting question…"}{" "}
        <Button compact onClick={cancel}>
          Cancel
        </Button>
      </div>
    ) : error ? (
      <p role="alert">
        {error}{" "}
        <Button compact onClick={cancel}>
          Dismiss
        </Button>
      </p>
    ) : proposal ? (
      <div
        role="status"
        className={
          "ed-enter flex items-center gap-1 rounded-ed-control bg-ed-accent-soft font-sans text-[13px] leading-tight font-normal text-ed-accent " +
          (compactLabel ? "px-1 " : "mb-3 min-h-12 px-2 py-1.5 ") +
          spacing
        }
      >
        <span className={compactLabel ? "mr-1 max-sm:text-xs" : "mr-auto"}>
          {compactLabel ? (
            <>
              <span className="max-sm:hidden">{proposal.label}</span>
              <span className="sm:hidden">{compactLabel}</span>
            </>
          ) : (
            proposal.label
          )}
        </span>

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
          disabled={state.saving[docId]}
          className={"shrink-0 whitespace-nowrap" + (compactLabel ? " max-sm:px-1" : "")}
          onClick={() => {
            if (value) {
              kept.current = review?.token;
              commit(value);
              void saveDoc(docId);
            }
            clear();
          }}
        >
          <Check className={compactLabel ? "max-sm:hidden" : undefined} />
          Keep
        </Button>
      </div>
    ) : null;
  return {
    busy,
    error,
    cancel,
    start,
    suggest,
    bar,
    value,
    edit,
    changeProposal,
    label: proposal?.label,
  };
}
