import { useSyncExternalStore } from "react";
let nextNotice = 0;
type Notice = { id: number; message: string; action?: () => void; label: string; duration: number };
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
  const notice = { id: ++nextNotice, message, action, label, duration };
  notices = [...notices, notice];
  listeners.forEach((l) => l());
  return notice;
}
