import { Ellipsis, Plus } from "lucide-react";
import { Select, Menu, Popover, Button, IconButton } from "../ui";
import type { ExamSection, AnswerSpace } from "../types";
import type { Change } from "./Paper";

export function nextSectionTitle(rows: { title: string }[]) {
  const used = new Set(
    rows.map((r) =>
      r.title
        .trim()
        .match(/^section\s+([a-z]+)\b/i)?.[1]
        ?.toUpperCase(),
    ),
  );
  for (let i = 1; ; i++) {
    let letters = "";
    for (let n = i; n > 0; n = Math.floor((n - 1) / 26))
      letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
    if (!used.has(letters)) return "Section " + letters;
  }
}

export const spaces = {
  none: "None (answer booklet)",
  compact: "Compact",
  medium: "Medium",
  generous: "Generous",
};
export function SectionTools({
  section,
  change,
  remove,
  index,
}: {
  section: ExamSection;
  change: Change<ExamSection>;
  remove?: () => void;
  index: number;
}) {
  return (
    <Popover
      align="end"
      label="Section options"
      trigger={
        <IconButton
          compact
          label={"Section " + (index + 1) + " options"}
          className="ex-section-remove"
        >
          <Ellipsis />
        </IconButton>
      }
    >
      {(close) => (
        <div className="grid gap-3 p-2">
          <Select
            label="Space for answers"
            value={section.answerSpace ?? ""}
            onChange={(e) =>
              change((s) => {
                s.answerSpace = (e.target.value || undefined) as AnswerSpace | undefined;
              })
            }
          >
            <option value="">Paper setting</option>
            {Object.entries(spaces).map(([v, text]) => (
              <option key={v} value={v}>
                {text}
              </option>
            ))}
          </Select>
          {remove && (
            <Button
              variant="ghost"
              className="text-ed-danger"
              onClick={() => {
                close();
                remove();
              }}
            >
              Remove section
            </Button>
          )}
        </div>
      )}
    </Popover>
  );
}
export function AddSection({
  add,
  disabled,
}: {
  add: (kind: ExamSection["kind"]) => void;
  disabled?: boolean;
}) {
  return (
    <Menu
      label="Add section"
      trigger={
        <Button compact disabled={disabled} variant="ghost">
          <Plus />
          Add section
        </Button>
      }
      items={[
        { label: "Structured questions", onSelect: () => add("structured") },
        { label: "Objective questions", onSelect: () => add("objective") },
      ]}
    />
  );
}
