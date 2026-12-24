import { useWorkspace } from "../../lib/workspace";
import { validView } from "./viewState";
import { useCallback, useLayoutEffect, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";

export function useEditorBack(hub: string) {
  const navigate = useNavigate();
  const { state } = useLocation();
  return () => (state?.fromStudio ? navigate(-1) : navigate(hub));
}

// The same URL can represent two independent half-written documents. Scope
// transient UI to the browser entry, including the initial direct visit.
function useEntryKey(name: string) {
  const { userId } = useWorkspace();
  const { key, pathname } = useLocation();
  const entry = window.navigation?.currentEntry?.key ?? key;
  if (entry === "default" && history.state?.idx === undefined) return "";
  return "paperforge:view:" + userId + ":" + entry + ":" + pathname + ":" + name;
}
function read<T>(key: string, fallback: T, name: string): T {
  try {
    if (!key) return fallback;
    // Older history entries stored per-line IDs under the original picker key.
    const raw =
      sessionStorage.getItem(key) ??
      (name === "scope"
        ? sessionStorage.getItem(key.slice(0, -name.length) + "ex" + "cerpts")
        : null);
    if (raw !== null) {
      const value = JSON.parse(raw);
      if (validView(name, value, fallback)) return value;
    }
  } catch {
    // A blocked storage area or unreadable entry should not prevent editing.
  }
  return fallback;
}
function write(key: string, value: unknown) {
  try {
    if (!key) return;
    if (value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Keep the live React state when storage is full.
  }
}

export function useEntryState<T>(name: string, initial: T) {
  const key = useEntryKey(name);
  const action = useNavigationType();
  const [previous, setPrevious] = useState(key);
  const state = useState<T>(() => read(key, initial, name));
  const [value, setValue] = state;
  if (previous !== key) {
    setPrevious(key);
    if (action === "POP") setValue(read(key, initial, name));
  }
  useLayoutEffect(() => write(key, value), [key, value]);
  function clear() {
    // The caller may leave this step in the same event.
    write(key, undefined);
    setValue(initial);
  }
  return [value, setValue, clear] as const;
}

// Save on scroll as history traversal may already have detached the element
// by the time the outgoing page unmounts.
export function useEntryScroll(name: string) {
  const key = useEntryKey(name);
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const saved = read<{ top: number; left: number } | null>(key, null, "scroll");
      if (saved) {
        el.scrollTop = saved.top;
        el.scrollLeft = saved.left;
      }
      const save = () => write(key, { top: el.scrollTop, left: el.scrollLeft });
      const target = el === document.documentElement ? document : el;
      target.addEventListener("scroll", save);
      return () => {
        target.removeEventListener("scroll", save);
      };
    },
    [key],
  );
}
