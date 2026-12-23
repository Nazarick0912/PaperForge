import { useSyncExternalStore } from "react";
type Notice = { message: string; action?: () => void; label: string; duration: number };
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
export function toast(
  message: string,
  action?: () => void,
  label = "Undo",
  duration = label === "Open source" ? 8000 : 3000,
) {
  notices = [...notices, { message, action, label, duration }];
  listeners.forEach((l) => l());
}
