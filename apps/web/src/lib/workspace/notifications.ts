import { useSyncExternalStore } from "react";
type Notice = { message: string; action?: () => void; label?: string };
let notices: Notice[] = [];
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useNotices() {
  return useSyncExternalStore(subscribe, () => notices);
}
export function clearNotices() {
  notices = [];
  listeners.forEach((listener) => listener());
}
export function dismiss(notice: Notice) {
  notices = notices.filter((n) => n !== notice);
  listeners.forEach((l) => l());
}
export function toast(message: string, action?: () => void, label = "Undo") {
  notices = [...notices, { message, action, label }];
  listeners.forEach((l) => l());
}
