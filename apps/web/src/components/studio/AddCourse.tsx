import { useId, useRef, useState, type FormEvent, type Ref } from "react";
import type { Course } from "@paperforge/shared";

import { isApiClientError } from "../../lib/api/errors";
import { createCourse, errorMessage } from "../../lib/workspace";
import { Button, TextField } from "./Controls";

export function courseCodeError(error: unknown) {
  return isApiClientError(error) && error.status === 409
    ? "A course already uses this code. Enter a different code."
    : undefined;
}

export function CourseFields({
  code,
  title,
  onCode,
  onTitle,
  codeInput,
  codeError,
  busy,
}: {
  code: string;
  title: string;
  onCode: (value: string) => void;
  onTitle: (value: string) => void;
  codeInput?: Ref<HTMLInputElement>;
  codeError?: string;
  busy: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <TextField
        ref={codeInput}
        label="Course code"
        placeholder="e.g. BIO101"
        required
        autoFocus
        maxLength={32}
        value={code}
        error={codeError}
        onChange={(event) => onCode(event.target.value)}
        readOnly={busy}
      />
      <TextField
        label="Course title"
        placeholder="e.g. Introduction to biology"
        required
        maxLength={160}
        value={title}
        onChange={(event) => onTitle(event.target.value)}
        readOnly={busy}
      />
    </div>
  );
}

export function AddCourse({
  onAdded,
  onCancel,
  compact = false,
}: {
  onAdded: (course: Course) => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const heading = useId();
  const codeInput = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [codeError, setCodeError] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !code.trim() || !title.trim()) return;
    setBusy(true);
    setError("");
    setCodeError(undefined);
    try {
      const course = await createCourse({ code: code.trim(), title: title.trim() });
      if (!codeInput.current) return;
      setCode("");
      setTitle("");
      codeInput.current.focus();
      onAdded(course);
    } catch (e) {
      const duplicate = courseCodeError(e);
      if (duplicate) {
        setCodeError(duplicate);
        codeInput.current?.focus();
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-labelledby={heading}
      className={`grid rounded-lg border border-ed-line bg-ed-canvas ${compact ? "gap-2 p-2" : "gap-3 p-3"}`}
      onSubmit={(event) => void submit(event)}
    >
      <h3 id={heading} className={compact ? "sr-only" : "font-semibold"}>
        Add course
      </h3>
      <CourseFields
        codeInput={codeInput}
        code={code}
        title={title}
        codeError={codeError}
        busy={busy}
        onCode={(value) => {
          setCode(value);
          setCodeError(undefined);
        }}
        onTitle={setTitle}
      />
      {error && (
        <p role="alert" className="text-ed-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button compact={compact} disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button
          compact={compact}
          type="submit"
          variant="primary"
          disabled={busy || !code.trim() || !title.trim()}
        >
          {busy ? "Saving…" : "Save course"}
        </Button>
      </div>
    </form>
  );
}
