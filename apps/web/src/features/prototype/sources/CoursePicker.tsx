import { useState } from "react";
import { addCourse, courseCodes, useWorkspace } from "../store";
import { Button, Select, TextField } from "../ui";

export const otherCourse = "__other_course__";

export function CoursePicker({
  value,
  onChange,
  emptyLabel,
  showLabel,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  emptyLabel: string;
  showLabel?: boolean;
  disabled?: boolean;
}) {
  const courses = courseCodes(useWorkspace());
  const [draft, setDraft] = useState("");
  function add() {
    if (draft.trim()) onChange(addCourse(draft));
  }
  return (
    <>
      <Select
        aria-label="Course"
        label={showLabel ? "Course" : undefined}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          setDraft("");
          onChange(event.target.value);
        }}
      >
        <option value="">{emptyLabel}</option>
        {courses.map((code) => (
          <option key={code}>{code}</option>
        ))}
        <option value={otherCourse}>Other course…</option>
      </Select>
      {value === otherCourse && (
        <div className="col-span-full row-start-2 flex items-end gap-2">
          <TextField
            label="Course code"
            maxLength={24}
            placeholder="e.g. HIS 2010"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                add();
              }
            }}
          />
          <Button className="shrink-0" disabled={!draft.trim()} onClick={add}>
            Add course
          </Button>
        </div>
      )}
    </>
  );
}
