import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useWorkspace, type QuizDoc } from "../../lib/workspace";

import { score, type Attempt } from "./scoring";

interface Saved {
  current: string;
  attempts: Record<string, Attempt>;
  versions: Record<string, string>;
  results: boolean;
  scroll: number;
}

function restore(doc: QuizDoc, key: string, initial?: string | null) {
  const attempts: Saved["attempts"] = {};
  let saved: Saved | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    // The preview also works with session storage disabled.
  }
  for (const q of doc.questions) {
    const entry = saved?.attempts?.[q.id];
    if (
      typeof entry?.value === "string" &&
      typeof entry.checked === "boolean" &&
      // An answer typed and then cleared is not an attempt to resume.
      (entry.value || entry.checked) &&
      saved?.versions?.[q.id] === JSON.stringify(q)
    )
      attempts[q.id] = entry;
  }
  const results =
    !!saved?.results && score(doc.questions, attempts).checked === doc.questions.length;
  const current =
    saved?.results && !results
      ? doc.questions.find((q) => !attempts[q.id])?.id
      : Object.keys(attempts).length
        ? saved?.current
        : initial;
  return {
    attempts,
    results,
    index: Math.max(
      0,
      doc.questions.findIndex((q) => q.id === current),
    ),
    scroll: saved && (results || (!saved.results && saved.current === current)) ? saved.scroll : 0,
  };
}

export function useAttempt(doc: QuizDoc, initial?: string | null) {
  const { userId } = useWorkspace();
  const key = "paperforge:quiz-preview:" + userId + ":" + doc.id;
  const [resume] = useState(() => restore(doc, key, initial));
  const [choosing, choose] = useState(() =>
    Object.values(resume.attempts).some((a) => a.checked || a.value),
  );
  const [restoreScroll, setRestoreScroll] = useState(!choosing);
  const [index, set] = useState(resume.index);
  const [attempts, record] = useState(resume.attempts);
  const [results, finish] = useState(resume.results);
  const versions = useMemo(
    () => Object.fromEntries(doc.questions.map((q) => [q.id, JSON.stringify(q)])),
    [doc.questions],
  );
  useLayoutEffect(() => {
    if (choosing) return;
    const current = doc.questions[index]!.id;
    function save() {
      try {
        if (
          !Object.keys(attempts).length &&
          !index &&
          !results &&
          !document.documentElement.scrollTop
        ) {
          sessionStorage.removeItem(key);
          return;
        }
        const snapshot: Saved = {
          current,
          versions,
          attempts,
          results,
          scroll: document.documentElement.scrollTop,
        };
        sessionStorage.setItem(key, JSON.stringify(snapshot));
      } catch {
        // Keep the in-memory attempt if storage is full.
      }
    }
    save();
    window.addEventListener("pagehide", save);
    return () => {
      save();
      window.removeEventListener("pagehide", save);
    };
  }, [choosing, attempts, results, index, doc, key, versions]);
  useEffect(() => {
    if (!restoreScroll) return;
    // Restore after the shell resets the scroll position on route changes.
    const frame = requestAnimationFrame(() => {
      document.documentElement.scrollTop = resume.scroll;
    });
    return () => cancelAnimationFrame(frame);
  }, [resume, restoreScroll]);
  return {
    index,
    set,
    attempts,
    record,
    results,
    finish,
    choosing,
    choose: (resume: boolean) => {
      choose(false);
      setRestoreScroll(resume);
    },
  };
}
