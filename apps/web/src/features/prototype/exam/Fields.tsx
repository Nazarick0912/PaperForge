import { useState } from "react";
import { RichTextField, RichTextView } from "../ui";

type Setter<T> = (value: T) => void;

export function Words({
  value,
  change,
  label,
  hint,
}: {
  value: string;
  change?: Setter<string>;
  label: string;
  hint?: string;
}) {
  return change ? (
    <RichTextField label={label} placeholder={hint ?? label} value={value} onChange={change} />
  ) : (
    <RichTextView value={value} />
  );
}
export function Plain({
  value,
  change,
  label,
}: {
  value: string;
  change?: Setter<string>;
  label: string;
}) {
  if (!change) return value;
  return (
    <textarea
      className="ed-inline"
      rows={1}
      aria-label={label}
      value={value}
      placeholder={label}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onChange={(e) => change(e.target.value.replaceAll("\n", " "))}
    />
  );
}
export function NumberInText({
  value,
  change,
  label,
}: {
  value: number;
  change?: Setter<number>;
  label: string;
}) {
  const [empty, setEmpty] = useState(false);
  if (!change) return value;
  return (
    <input
      inputMode="numeric"
      className="ed-inline"
      aria-label={label}
      value={empty ? "" : value}
      style={{ width: Math.max(1, String(value).length) + "ch" }}
      onFocus={(e) => e.target.select()}
      onBlur={() => setEmpty(false)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setEmpty(!raw);
        if (/^\d{1,4}$/.test(raw) && Number(raw) > 0) change(Number(raw));
      }}
    />
  );
}
