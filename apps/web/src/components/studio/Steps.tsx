import { useEffect, useState } from "react";
import { AlertTriangle, Check, X } from "lucide-react";

export type ProgressReporter = {
  working: (label: string) => void;
  saving: (label: string) => void;
};

export type ProgressStep = {
  id: string;
  label: string;
  detail?: string;
  state: "done" | "active" | "next" | "warn" | "failed";
};

const marker = {
  done: "border-transparent bg-ed-accent-soft text-ed-accent",
  active: "border-ed-accent bg-ed-surface text-ed-accent",
  next: "border-ed-line-strong bg-ed-surface",
  warn: "border-transparent bg-ed-warn-soft text-ed-warn",
  failed: "border-transparent bg-ed-danger-soft text-ed-danger",
};

function Clock({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  return (
    <>
      <span aria-hidden="true" className="text-xs text-ed-ink-3 tabular-nums">
        {minutes ? minutes + "m " + String(seconds % 60).padStart(2, "0") : seconds}s
      </span>
      {seconds >= 20 && (
        <span className="mt-1 w-full text-[13px] text-ed-ink-2">
          Still working. Long sources can take a few minutes.
        </span>
      )}
    </>
  );
}

export function Steps({
  steps,
  startedAt,
}: {
  steps: readonly ProgressStep[];
  startedAt?: number;
}) {
  return (
    <ol className="text-sm">
      {steps.map(({ id, label, detail, state }) => (
        <li
          key={id}
          aria-current={state === "active" ? "step" : undefined}
          className="relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2.5 pb-3 not-last:before:absolute not-last:before:top-5 not-last:before:bottom-0 not-last:before:left-[9px] not-last:before:border-l not-last:before:border-ed-line-strong last:pb-0"
        >
          <span
            aria-hidden="true"
            className={
              "relative grid size-5 place-items-center rounded-full border [&_svg]:size-3 " +
              marker[state]
            }
          >
            {state === "done" && <Check />}
            {state === "warn" && <AlertTriangle />}
            {state === "failed" && <X />}
            {state === "active" && (
              <span className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" />
            )}
          </span>
          <div className={state === "next" ? "text-ed-ink-3" : ""}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className={state === "active" ? "font-semibold" : ""}>{label}</span>
              {state === "active" && startedAt !== undefined && (
                <Clock key={startedAt} startedAt={startedAt} />
              )}
            </div>
            {state === "done" && <span className="sr-only">Done</span>}
            {detail && <p className="text-[13px] text-ed-ink-2">{detail}</p>}
            {state === "active" && (
              <div
                aria-hidden="true"
                className="relative mt-2 h-0.5 overflow-hidden rounded-full bg-ed-accent-soft motion-safe:after:absolute motion-safe:after:inset-0 motion-safe:after:animate-[ed-sweep_1.4s_ease-in-out_infinite] motion-safe:after:bg-linear-to-r motion-safe:after:bg-size-[200%_100%] motion-safe:after:from-transparent motion-safe:after:from-30% motion-safe:after:via-ed-accent motion-safe:after:to-transparent motion-safe:after:to-70%"
              />
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
