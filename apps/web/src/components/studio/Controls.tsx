import { useId, useRef, type ComponentProps, type ReactNode } from "react";
import { Minus, Plus, X } from "lucide-react";
import type { Doc, Source } from "../../lib/workspace";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  compact?: boolean;
};
export function Button({
  variant = "secondary",
  compact,
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`ed-button ed-${variant} ${compact ? "ed-compact" : ""} ${className}`}
      {...props}
    />
  );
}
export function IconButton({
  label,
  variant = "ghost",
  className = "",
  ...props
}: ButtonProps & { label: string }) {
  return (
    <Button
      variant={variant}
      className={"ed-icon " + className}
      aria-label={label}
      title={label}
      {...props}
    />
  );
}
type FieldProps = { label?: ReactNode; error?: string; hint?: ReactNode };
function Field({
  label,
  error,
  hint,
  children,
  id,
  ...props
}: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5" {...props}>
      {label && (
        <label className="font-medium" htmlFor={id}>
          {label}
        </label>
      )}
      {children}
      {(error || hint) && (
        <div
          id={id + "-hint"}
          className={`text-[13px] ${error ? "text-ed-danger" : "text-ed-ink-3"}`}
        >
          {error || hint}
        </div>
      )}
    </div>
  );
}
function useField<T extends FieldProps & { className?: string; id?: string }>(props: T) {
  const generated = useId();
  const { label, hint, error, className = "", id = generated, ...rest } = props;
  return {
    wrapper: { label, hint, error, id },
    input: {
      id,
      className: "ed-input " + className,
      "aria-invalid": !!error,
      "aria-describedby": hint || error ? id + "-hint" : undefined,
      ...rest,
    },
  };
}
export function TextField(props: ComponentProps<"input"> & FieldProps) {
  const { wrapper, input } = useField(props);
  return (
    <Field {...wrapper}>
      <input {...input} />
    </Field>
  );
}
export function TextArea(props: ComponentProps<"textarea"> & FieldProps) {
  const { wrapper, input } = useField(props);
  return (
    <Field {...wrapper}>
      <textarea rows={3} {...input} />
    </Field>
  );
}
export function Select(props: ComponentProps<"select"> & FieldProps) {
  const { wrapper, input } = useField(props);
  return (
    <Field {...wrapper}>
      <select {...input} />
    </Field>
  );
}
export function Checkbox({
  label,
  className = "",
  ...props
}: Omit<ComponentProps<"input">, "type"> & { label: ReactNode }) {
  return (
    <label className={"flex min-h-11 items-center gap-2 sm:min-h-8 " + className}>
      <input className="size-4 shrink-0" type="checkbox" {...props} />
      {label}
    </label>
  );
}
export function Stepper({
  label,
  value,
  onChange,
  min = 0,
  max = 999,
  step = 1,
  disabled,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}) {
  function commit(n: number) {
    onChange(Math.max(min, Math.min(max, n)));
  }
  return (
    <div
      className="inline-flex items-center rounded-ed-control border border-ed-line-strong bg-ed-surface"
      role="group"
      aria-label={label}
    >
      <IconButton
        compact
        label={"Decrease " + label}
        disabled={disabled || value <= min}
        onClick={() => commit(value - step)}
      >
        <Minus size={15} />
      </IconButton>
      <input
        type="number"
        aria-label={label}
        disabled={disabled}
        className="ed-number w-12 text-center"
        min={min}
        max={max}
        step={step}
        key={value}
        defaultValue={value}
        onBlur={(e) => {
          const el = e.currentTarget;
          if (el.value && Number.isFinite(el.valueAsNumber)) {
            if (el.validity.stepMismatch) el.stepUp(0);
            commit(el.valueAsNumber);
          }
          el.value = String(value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      <IconButton
        compact
        label={"Increase " + label}
        disabled={disabled || value >= max}
        onClick={() => commit(value + step)}
      >
        <Plus size={15} />
      </IconButton>
    </div>
  );
}
export function Chip({
  children,
  onRemove,
  className = "",
}: {
  children: ReactNode;
  onRemove?: () => void;
  className?: string;
}) {
  return (
    <span
      className={
        "inline-flex max-w-full items-center gap-1 rounded-md bg-ed-sunken px-2 py-0.5 text-[13px] text-ed-ink-2 " +
        className
      }
    >
      {children}
      {onRemove && (
        <button
          type="button"
          aria-label={typeof children === "string" ? "Remove " + children : "Remove"}
          title="Remove"
          className="grid size-10 place-items-center sm:size-5"
          onClick={onRemove}
        >
          <X size={14} />
        </button>
      )}
    </span>
  );
}
export function StatusLabel({
  status,
  dirty,
  pending,
}: {
  status: Doc["status"];
  dirty?: boolean;
  pending: number;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-ed-ink-2">
      <span
        className={
          "size-1.5 shrink-0 rounded-full " +
          (dirty || pending ? "bg-ed-warn" : status === "ready" ? "bg-ed-ok" : "bg-ed-ink-3")
        }
      />
      <span>
        {pending ? "Suggestion waiting" : status === "ready" ? "Ready to export" : "Draft"}
        {dirty && <span className="block text-xs text-ed-ink-3">Unsaved changes</span>}
      </span>
    </span>
  );
}
export function FormatBadge({ format }: { format: Source["format"] }) {
  return (
    <span
      className={
        "inline-flex h-8 w-12 shrink-0 items-center justify-center rounded-md text-xs font-semibold uppercase " +
        {
          pdf: "bg-ed-danger-soft text-ed-danger",
          docx: "bg-ed-slides-soft text-ed-slides",
          pptx: "bg-ed-quiz-soft text-ed-quiz",
        }[format]
      }
    >
      {format}
    </span>
  );
}
export function PageHeader({
  title,
  actions,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
      {actions ?? children}
    </header>
  );
}
export function EmptyState({
  title,
  children,
  action,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="grid justify-items-center gap-3 px-4 py-12 text-center">
      <h2 className="text-xl font-semibold">{title}</h2>
      {children && <div className="max-w-prose text-ed-ink-2">{children}</div>}
      {action}
    </div>
  );
}
export function Skeleton({ className = "h-5 w-full" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={"rounded-md bg-ed-sunken motion-safe:animate-pulse " + className}
    />
  );
}
type Options<T extends string> = {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: ReactNode; disabled?: boolean }[];
};
function OptionGroup<T extends string>({
  label,
  value,
  onChange,
  options,
  tabs,
}: Options<T> & { tabs?: boolean }) {
  const group = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={group}
      role={tabs ? "tablist" : "radiogroup"}
      aria-label={label}
      className={tabs ? "ed-tabs" : "ed-segments"}
      onKeyDown={(e) => {
        const buttons = Array.from(
          group.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [],
        );
        const index = buttons.indexOf(e.target as HTMLButtonElement);
        if (index < 0) return;
        const next: Record<string, number> = {
          Home: 0,
          End: buttons.length - 1,
          ArrowLeft: index - 1,
          ArrowRight: index + 1,
          ArrowUp: index - 1,
          ArrowDown: index + 1,
        };
        const target = next[e.key];
        if (typeof target !== "number") return;
        e.preventDefault();
        const button = buttons[(target + buttons.length) % buttons.length];
        button?.focus();
        button?.click();
      }}
    >
      {options.map((item) => (
        <button
          key={item.value}
          type="button"
          role={tabs ? "tab" : "radio"}
          aria-selected={tabs ? value === item.value : undefined}
          aria-checked={tabs ? undefined : value === item.value}
          disabled={item.disabled}
          tabIndex={item.value === value ? 0 : -1}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
export function Tabs<T extends string>(props: Options<T>) {
  return <OptionGroup {...props} tabs />;
}
export function SegmentedControl<T extends string>(props: Options<T>) {
  return <OptionGroup {...props} />;
}
