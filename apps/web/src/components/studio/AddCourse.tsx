import { useId, useRef, useState, type FormEvent } from "react";
import type { Course } from "@paperforge/shared";

import { createCourse, errorMessage } from "../../lib/workspace";
import { Button, TextField } from "./Controls";

export function AddCourse({
  onAdded,
  onCancel,
  compact = false,
}: {
  onAdded: (course: Course) => void;
  onCancel: () => void;
  compact?: boolean;
}) {
  const heading = useId();
  const codeInput = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !code.trim() || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      const course = await createCourse({ code: code.trim(), title: title.trim() });
      if (!codeInput.current) return;
      setCode("");
      setTitle("");
      codeInput.current.focus();
      onAdded(course);
    } catch (e) {
      setError(errorMessage(e));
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
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <TextField
          ref={codeInput}
          label="Course code"
          required
          autoFocus
          maxLength={32}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          readOnly={busy}
        />
        <TextField
          label="Course title"
          required
          maxLength={160}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          readOnly={busy}
        />
      </div>
      {error && (
        <p role="alert" className="text-ed-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button compact={compact} disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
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
