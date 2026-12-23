import { useSyncExternalStore } from "react";
let nextNotice = 0;
type Notice = {
  id: number;
  message: string;
  action?: () => void;
  label: string;
  duration: number;
  scope?: symbol;
};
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
export function clearNotices(scope?: symbol) {
  notices = scope ? notices.filter((n) => n.scope !== scope) : [];
  listeners.forEach((listener) => listener());
}
export function dismiss(notice: Notice) {
  notices = notices.filter((n) => n !== notice);
  listeners.forEach((l) => l());
}
export function toast(
  message: string,
  action?: () => void,
  label = "Undo",
  duration = label === "Open source" ? 8000 : 3000,
  scope?: symbol,
) {
  const notice = { id: ++nextNotice, message, action, label, duration, scope };
  notices = [...notices, notice];
  listeners.forEach((l) => l());
  return notice;
}
