import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { ExamPaper, AnswerSpace, PaperFormat } from "../types";
import { Checkbox, Drawer, IconButton, SegmentedControl, Select, TextField } from "../ui";
import { spaces } from "./Sections";
import { translate } from "./words";
import type { Update } from "./Paper";

import type { CoverDetails } from "./defaults";
const styles = [
  { value: "fraction", label: "(10/100)" },
  { value: "marks", label: "(10 marks)" },
  { value: "brackets", label: "[10]" },
] as const;
export function summary(format: PaperFormat) {
  return [
    ...(format.confidential ? ["SULIT"] : []),
    styles.find((s) => s.value === format.markStyle)?.label,
    format.bilingual ? "English and Bahasa Melayu" : "English",
  ].join(" · ");
}
export function FormatFields({
  value,
  patch,
  composer = false,
}: {
  composer?: boolean;
  value: CoverDetails;
  patch: (changes: Partial<CoverDetails>) => void;
}) {
  const { format } = value;
  const [emptyDuration, setEmptyDuration] = useState(false);
  function set(changes: Partial<PaperFormat>) {
    patch({ format: { ...format, ...changes } });
  }
  function check(
    key: "confidential" | "bilingual" | "restartNumbering" | "candidateBox",
    label: string,
  ) {
    return (
      <Checkbox label={label} checked={format[key]} onChange={() => set({ [key]: !format[key] })} />
    );
  }
  function field(
    key: Exclude<keyof CoverDetails, "durationMinutes" | "format">,
    label: string,
    hint?: string,
  ) {
    return (
      <TextField
        label={label}
        value={value[key]}
        hint={hint}
        onChange={(e) => patch({ [key]: e.target.value })}
      />
    );
  }
  return (
    <div className="grid gap-3.5 text-sm">
      <div className="grid justify-items-start gap-2">
        <span className="font-medium">Mark style</span>
        <SegmentedControl
          label="Mark style"
          value={format.markStyle}
          options={[...styles]}
          onChange={(markStyle) => set({ markStyle })}
        />
      </div>
      {check("confidential", "SULIT on every page")}
      {check("bilingual", "English and Bahasa Melayu")}
      {check("restartNumbering", "Restart numbering in each section")}
      {check("candidateBox", "Name and matric number box")}
      <Select
        label="Space for answers"
        value={format.answerSpace}
        onChange={(e) => set({ answerSpace: e.target.value as AnswerSpace })}
      >
        {Object.entries(spaces).map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </Select>
      <h3 className="mt-2 border-t border-ed-line pt-4 text-base font-semibold">Cover details</h3>
      {field("heading", "Examination")}
      {field("session", "Academic session")}
      {field("sitting", "Month and year")}
      {!composer && field("courseCode", "Course code")}
      {field("courseTitle", "Course title")}
      {format.bilingual && field("courseTitleMalay", "Course title in Malay")}
      {field("assessment", "Assessment line", "TEST 2 (10%)")}
      {!composer && (
        <TextField
          type="number"
          min={1}
          max={999}
          label="Duration (minutes)"
          value={emptyDuration ? "" : value.durationMinutes}
          onBlur={() => setEmptyDuration(false)}
          onChange={(e) => {
            const minutes = Math.floor(e.target.valueAsNumber);
            setEmptyDuration(!e.target.value);
            if (minutes > 0) patch({ durationMinutes: Math.min(999, minutes) });
          }}
        />
      )}
      {field("institution", "Institution")}
      {field("school", "School")}
    </div>
  );
}
export function FormatPanel({
  doc,
  update,
  close,
}: {
  doc: ExamPaper;
  update: Update;
  close: () => void;
}) {
  const [wide, setWide] = useState(window.innerWidth >= 1024);
  useEffect(() => {
    const resize = () => setWide(window.innerWidth >= 1024);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const fields = (
    <FormatFields
      value={doc}
      patch={(patch) =>
        update(
          (d) => {
            if (patch.format?.bilingual && !d.format.bilingual)
              for (const line of d.instructions)
                if (!line.malay.trim()) line.malay = translate(line.text);
            Object.assign(d, patch);
          },
          { coalesceKey: patch.format ? undefined : "cover" + Object.keys(patch)[0] },
        )
      }
    />
  );
  return wide ? (
    <aside
      aria-label="Paper format"
      className="ex-dock w-80 shrink-0 overflow-y-auto border-l border-ed-line bg-ed-surface p-5 print:hidden"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Paper format</h2>
        <IconButton label="Close paper format" onClick={close}>
          <X />
        </IconButton>
      </div>
      {fields}
    </aside>
  ) : (
    <Drawer title="Paper format" open onClose={close}>
      {fields}
    </Drawer>
  );
}
