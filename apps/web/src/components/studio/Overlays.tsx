import {
  cloneElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button, IconButton } from "./Controls";

type PanelProps = {
  open: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
  dismissible?: boolean;
  closeLabel?: string;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
};
function showPanel(dialog: HTMLDialogElement) {
  if (dialog.showModal) dialog.showModal();
  else dialog.open = true;
}
function Panel({
  open,
  returnFocus,
  dismissible = true,
  closeLabel = "Close",
  onClose,
  title,
  children,
  footer,
  className = "",
  drawer,
}: PanelProps & { drawer?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    const previous = returnFocus?.current ?? document.activeElement;
    showPanel(el);
    return () => {
      const active = document.activeElement;
      el.close?.();
      if (!(previous instanceof HTMLElement) || (active !== document.body && !el.contains(active)))
        return;
      queueMicrotask(() => {
        if (
          previous.isConnected &&
          document.activeElement === document.body &&
          (!el.isConnected || !el.open)
        )
          previous.focus({ preventScroll: true });
      });
    };
  }, [open, returnFocus]);
  if (!open) return null;
  return createPortal(
    <dialog
      ref={ref}
      aria-labelledby={label}
      closedby={dismissible ? undefined : "none"}
      onKeyDown={(e) => {
        if (!dismissible && e.key === "Escape") e.preventDefault();
      }}
      onClose={({ currentTarget: dialog }) => {
        // Older Chromium can force-close on a second Escape despite cancelling the event.
        if (!dismissible && dialog.isConnected && !dialog.open) showPanel(dialog);
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
      onClick={(e) => {
        if (!dismissible || e.target !== e.currentTarget) return;
        const b = e.currentTarget.getBoundingClientRect();
        if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
          onClose();
      }}
      className={"ed-root ed-panel " + (drawer ? "ed-drawer " : "ed-dialog ") + className}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-ed-line px-4 py-3 sm:px-6">
        <h2 className="min-w-0 text-xl leading-snug font-semibold wrap-anywhere" id={label}>
          {title}
        </h2>
        {dismissible && (
          <IconButton label={closeLabel} onClick={onClose}>
            <X />
          </IconButton>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">{children}</div>
      {footer && (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-ed-line px-4 py-3 sm:px-6">
          {footer}
        </footer>
      )}
    </dialog>,
    document.body,
  );
}
export function Dialog(props: PanelProps) {
  return <Panel {...props} />;
}
export function Drawer(props: PanelProps) {
  return <Panel {...props} drawer />;
}
export function ConfirmDialog({
  open,
  title,
  children,
  onClose,
  onConfirm,
  confirmLabel = "Delete",
  danger = true,
}: Omit<PanelProps, "footer"> & {
  onConfirm: () => void;
  confirmLabel?: string;
  danger?: boolean;
}) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant={danger ? "danger" : "primary"}
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

type Trigger = ReactElement<ComponentProps<"button">>;
type FloatingProps = {
  label: string;
  align?: "start" | "end";
  className?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
};
type Anchor = { anchor: HTMLElement; onClose: () => void };
function Floating({
  label,
  align = "start",
  className = "",
  anchor,
  onClose,
  children,
  menu,
  fromEnd,
}: FloatingProps & Anchor & { menu?: boolean; fromEnd?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const container = anchor.closest("dialog") ?? document.body;
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    function position() {
      if (!el) return;
      const a = anchor.getBoundingClientRect();
      const x = align === "end" ? a.right - el.offsetWidth : a.left;
      const above = a.top - 8;
      const below = window.innerHeight - a.bottom - 8;
      if (anchor.isContentEditable) {
        // Keep the full equation field visible even if the panel needs to scroll.
        el.style.maxHeight =
          Math.min(window.innerHeight - 16, Math.max(160, above - 8, below - 8)) + "px";
      }
      const y =
        below - 8 < el.offsetHeight && above > below ? above - el.offsetHeight : a.bottom + 8;
      el.style.left = Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)) + "px";
      el.style.top = Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8)) + "px";
    }
    position();
    const items = el.querySelectorAll<HTMLElement>("button:enabled, a[href]");
    const first = menu
      ? items[fromEnd ? items.length - 1 : 0]
      : el.querySelector<HTMLElement>(
          "input:enabled,textarea:enabled,select:enabled,button:enabled,[tabindex='0']",
        );
    (first ?? el).focus({ preventScroll: true });
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(position) : undefined;
    observer?.observe(el);
    observer?.observe(anchor);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [anchor, align, menu, fromEnd]);
  function close() {
    anchor.focus({ preventScroll: true });
    onClose();
  }
  useLayoutEffect(() => {
    function outside(e: Event) {
      if (
        e.target instanceof Node &&
        !panel.current?.contains(e.target) &&
        !anchor.contains(e.target)
      )
        onClose();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  });
  return createPortal(
    <div
      ref={panel}
      tabIndex={-1}
      role={menu ? "menu" : "dialog"}
      aria-label={label}
      className={"ed-root ed-floating " + (menu ? "p-1 " : "p-4 ") + className}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          close();
          return;
        }
        if (!menu) return;
        if (e.key === "Tab") {
          close();
          return;
        }
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>("button:enabled, a[href]"),
        );
        const i = buttons.indexOf(e.target as HTMLElement);
        const index = (
          { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: buttons.length - 1 } as Record<
            string,
            number
          >
        )[e.key];
        if (typeof index === "number") {
          e.preventDefault();
          buttons[(index + buttons.length) % buttons.length]?.focus();
        }
      }}
    >
      {typeof children === "function" ? children(close) : children}
    </div>,
    container,
  );
}
function Triggered({
  trigger,
  menu,
  ...props
}: FloatingProps & { trigger: Trigger; menu?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [fromEnd, setFromEnd] = useState(false);
  return (
    <>
      {cloneElement(trigger, {
        "aria-haspopup": menu ? "menu" : "dialog",
        "aria-expanded": !!anchor,
        onClick: (e) => {
          e.stopPropagation();
          trigger.props.onClick?.(e);
          setFromEnd(false);
          setAnchor(anchor ? null : e.currentTarget);
        },
        onKeyDown: (e) => {
          trigger.props.onKeyDown?.(e);
          if (menu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setFromEnd(e.key === "ArrowUp");
            setAnchor(e.currentTarget);
          }
        },
      })}
      {anchor && (
        <Floating
          {...props}
          menu={menu}
          fromEnd={fromEnd}
          anchor={anchor}
          onClose={() => setAnchor(null)}
        />
      )}
    </>
  );
}
export function Popover(props: FloatingProps & ({ trigger: Trigger } | Anchor)) {
  return "trigger" in props ? <Triggered {...props} /> : <Floating {...props} />;
}
type MenuItem = {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
};
export function Menu({
  items,
  notice,
  ...props
}: Omit<FloatingProps, "children"> & {
  trigger: Trigger;
  notice?: (close: () => void) => ReactNode;
  items: readonly MenuItem[];
}) {
  return (
    <Triggered {...props} menu>
      {(close) => (
        <>
          {notice && (
            <p
              role="note"
              className="mb-1 border-b border-ed-line px-3 py-2 text-[13px] text-ed-warn"
            >
              {notice(close)}
            </p>
          )}
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={
                "flex min-h-11 w-full min-w-44 items-center gap-2.5 rounded-md px-3 py-2 text-left enabled:hover:bg-ed-sunken focus:bg-ed-sunken disabled:opacity-50 sm:min-h-9 [&_svg]:size-4 " +
                (item.danger ? "text-ed-danger" : "")
              }
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </>
      )}
    </Triggered>
  );
}
