import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AssessmentPresentationProfileSchema,
  DEFAULT_PRESENTATION_PROFILE,
  printedCourseCode,
  type AssessmentPresentationProfile as Profile,
  type PdfExportRequest,
} from "@paperforge/shared";
import { Checkbox, Select, TextArea, TextField } from "./Controls";

type Props = {
  value?: Profile;
  onChange: (next: Profile, options?: { coalesceKey?: string }) => void;
  courseCode?: string;
  quiz?: boolean;
  startAtHeader?: boolean;
};

const labels: Record<Profile["paperStyle"], string> = {
  standard: "Standard",
  "formal-examination": "Formal examination",
  "mixed-test": "Mixed test",
  "objective-test": "Objective test",
};
const marks: Record<Profile["markNotation"], string> = {
  "parentheses-marks": "(10 marks)",
  "fraction-total": "(10/100)",
  "square-brackets": "[10]",
};
const numbering: Record<Profile["numberingStyle"], string> = {
  standard: "1, (a), (i)",
  "academic-nested": "1. (a) (i), indented",
};
const pageStyles: Record<Profile["runningChrome"]["pageNumberStyle"], string> = {
  plain: "2",
  dashed: "- 2 -",
};
const spaces: Record<Profile["writeInSpace"], string> = {
  none: "None",
  compact: "Blank space",
  ruled: "Ruled lines",
};
const formalLabel = "CONFIDENTIAL";
const defaults = DEFAULT_PRESENTATION_PROFILE;
const presets: Record<Profile["paperStyle"], Partial<Profile>> = {
  standard: {},
  "formal-examination": {
    includeCoverPage: true,
    markNotation: "parentheses-marks",
    numberingStyle: "academic-nested",
    runningChrome: {
      showPageNumbers: true,
      pageNumberStyle: "dashed",
      showContinuationMarker: true,
      showCoverPageCount: true,
    },
  },
  "mixed-test": {
    markNotation: "parentheses-marks",
    numberingStyle: "academic-nested",
    writeInSpace: "ruled",
  },
  "objective-test": { markNotation: "parentheses-marks" },
};

function applyPreset(style: Profile["paperStyle"], profile: Profile): Profile {
  const next = { ...defaults, ...presets[style], paperStyle: style };
  next.languageMode = profile.languageMode;
  if (profile.continuousNumbering !== undefined)
    next.continuousNumbering = profile.continuousNumbering;
  if (profile.headerMeta) next.headerMeta = profile.headerMeta;
  const label = profile.confidentialityLabel;
  next.confidentialityLabel =
    style === "formal-examination"
      ? (label ?? formalLabel)
      : profile.paperStyle === "formal-examination" && label === formalLabel
        ? null
        : label;
  return next;
}

function Choice<T extends string>({
  label,
  choices,
  value,
  disabled,
  change,
}: {
  label: string;
  choices: Record<T, string>;
  value: T;
  disabled?: boolean;
  change: (value: T) => void;
}) {
  return (
    <Select
      label={label}
      value={value}
      disabled={disabled}
      className="disabled:bg-ed-sunken disabled:text-ed-ink-3"
      onChange={(event) => change(event.currentTarget.value as T)}
    >
      {Object.entries<string>(choices).map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </Select>
  );
}

// Keep the spelling and line breaks being typed while the preview uses validated values.
function FormatText({
  label,
  value,
  commit,
  multiline,
  hint,
  placeholder,
  maxLength,
}: {
  label: string;
  value: string;
  commit: (text: string) => string | undefined;
  multiline?: boolean;
  hint?: string;
  placeholder?: string;
  maxLength: number;
}) {
  const [input, setInput] = useState<{ raw: string; canonical: string; invalid: boolean }>();
  // Discard a stale edit when undo, redo or a preset replaces this field.
  if (input && input.canonical !== value) setInput(undefined);
  const current = input?.canonical === value ? input : undefined;
  function change(raw: string) {
    const canonical = commit(raw);
    setInput({ raw, canonical: canonical ?? value, invalid: canonical === undefined });
  }
  const props = {
    label,
    value: current?.raw ?? value,
    hint,
    placeholder,
    maxLength,
    onBlur: () => {
      if (!current?.invalid) setInput(undefined);
    },
    error: current?.invalid
      ? multiline
        ? "Use up to 20 lines of 500 characters each."
        : "Enter text on one line without control characters."
      : undefined,
  };
  return multiline ? (
    <TextArea {...props} rows={3} onChange={(event) => change(event.target.value)} />
  ) : (
    <TextField {...props} onChange={(event) => change(event.target.value)} />
  );
}

export function PaperFormat({ value, onChange, courseCode, quiz, startAtHeader }: Props) {
  const profile = value ?? defaults;
  const { headerMeta, languageMode, runningChrome } = profile;
  const bilingual = languageMode === "bilingual-en-ms";
  const [headerOpen, setHeaderOpen] = useState(
    () => startAtHeader || Object.values(headerMeta ?? {}).some(Boolean),
  );
  const headerFields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!startAtHeader) return;
    // Wait for the export dialog to close, because closing moves the focus.
    const frame = requestAnimationFrame(() =>
      headerFields.current?.querySelector("input")?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [startAtHeader]);

  function commit(next: Profile, key?: string) {
    const parsed = AssessmentPresentationProfileSchema.safeParse(next);
    if (!parsed.success) return false;
    if (JSON.stringify(parsed.data) !== JSON.stringify(profile))
      onChange(parsed.data, key ? { coalesceKey: "paper-format:" + key } : undefined);
    return true;
  }
  function change(patch: Partial<Profile>) {
    commit({ ...profile, ...patch });
  }
  function chrome(patch: Partial<Profile["runningChrome"]>) {
    change({ runningChrome: { ...runningChrome, ...patch } });
  }
  function header(key: keyof NonNullable<Profile["headerMeta"]>, label: string) {
    const multiline = key === "instructions" || key === "secondaryInstructions";
    const own = printedCourseCode(undefined, courseCode);
    const previous =
      key === "courseCode" ? printedCourseCode(profile, courseCode) : headerMeta?.[key];
    return (
      <FormatText
        label={label}
        value={Array.isArray(previous) ? previous.join("\n") : (previous ?? "")}
        multiline={multiline}
        hint={multiline ? "One instruction per line" : undefined}
        maxLength={multiline ? 20 * 500 + 19 : 200}
        commit={(raw) => {
          const meta = { ...headerMeta };
          if (multiline) {
            const lines = raw
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean);
            if (lines.length) meta[key] = lines;
            else delete meta[key];
          } else if (key === "courseCode") {
            const code = raw.trim();
            if (code && code === own) delete meta[key];
            else meta[key] = code || null;
          } else if (raw.trim()) meta[key] = raw.trim();
          else delete meta[key];
          const next = { ...profile };
          if (Object.keys(meta).length) next.headerMeta = meta;
          else delete next.headerMeta;
          if (!commit(next, key)) return;
          const stored = key === "courseCode" ? raw.trim() : meta[key];
          return Array.isArray(stored) ? stored.join("\n") : (stored ?? "");
        }}
      />
    );
  }

  return (
    <div className="@container min-w-0 text-sm">
      <div className="grid items-start gap-3 @min-[32rem]:grid-cols-2">
        <Choice
          label="Preset"
          choices={labels}
          value={profile.paperStyle}
          change={(style) => {
            if (style !== "standard") setHeaderOpen(true);
            commit(applyPreset(style, profile));
          }}
        />
        <Choice
          label="Mark style"
          choices={marks}
          value={profile.markNotation}
          change={(markNotation) => change({ markNotation })}
        />
        <Choice
          label="Question numbering"
          choices={quiz ? { standard: "Q1", "academic-nested": "1." } : numbering}
          value={profile.numberingStyle}
          change={(numberingStyle) => change({ numberingStyle })}
        />
        <Choice
          label="Space for answers"
          choices={spaces}
          value={profile.writeInSpace}
          change={(writeInSpace) => change({ writeInSpace })}
        />
        <FormatText
          label="Confidentiality label"
          value={profile.confidentialityLabel ?? ""}
          hint="Printed on every page, for example SULIT or CONFIDENTIAL"
          placeholder="None"
          maxLength={40}
          commit={(raw) => {
            const text = raw.trim();
            return commit({ ...profile, confidentialityLabel: text || null }, "label")
              ? text
              : undefined;
          }}
        />
        <Choice
          label="Page number style"
          choices={pageStyles}
          value={runningChrome.pageNumberStyle}
          disabled={!runningChrome.showPageNumbers}
          change={(pageNumberStyle) => chrome({ pageNumberStyle })}
        />
        <div className="grid gap-y-1 @min-[32rem]:col-span-2 @min-[32rem]:grid-cols-2 @min-[32rem]:gap-x-3">
          {!quiz && (
            <Checkbox
              label="Continue question numbers across sections"
              checked={!!profile.continuousNumbering}
              onChange={(e) => change({ continuousNumbering: e.target.checked })}
            />
          )}
          <Checkbox
            label="English and Bahasa Melayu labels"
            checked={bilingual}
            onChange={(e) => change({ languageMode: e.target.checked ? "bilingual-en-ms" : "en" })}
          />
          <Checkbox
            label="Cover page"
            checked={profile.includeCoverPage}
            onChange={(e) => change({ includeCoverPage: e.target.checked })}
          />
          {profile.includeCoverPage && (
            <Checkbox
              label="Print page count on cover"
              checked={runningChrome.showCoverPageCount}
              onChange={(e) => chrome({ showCoverPageCount: e.target.checked })}
            />
          )}
          <Checkbox
            label="Page numbers"
            checked={runningChrome.showPageNumbers}
            onChange={(e) => chrome({ showPageNumbers: e.target.checked })}
          />
          <Checkbox
            label="Continuation marker (…3/-)"
            checked={runningChrome.showContinuationMarker}
            onChange={(e) => chrome({ showContinuationMarker: e.target.checked })}
          />
        </div>
      </div>
      <details open={headerOpen}>
        <summary
          className="min-h-11 cursor-pointer py-3 font-medium"
          onClick={(event) => {
            event.preventDefault();
            setHeaderOpen(!headerOpen);
          }}
        >
          Header details
        </summary>
        {headerOpen && (
          <div ref={headerFields} className="grid items-start gap-3 @min-[32rem]:grid-cols-2">
            {header("institution", "Institution")}
            {header("facultyOrSchool", "Faculty or school")}
            {header("academicSession", "Academic session")}
            <div className="grid gap-3">
              {header("durationLabel", "Duration")}
              {bilingual && header("secondaryDurationLabel", "Duration in Malay")}
            </div>
            {header("courseCode", "Course code")}
            {header("courseTitle", "Course title")}
            {header("runningCode", "Running code")}
            <div className="grid gap-3 @min-[32rem]:col-span-2">
              {header("instructions", "Instructions")}
              {bilingual && header("secondaryInstructions", "Instructions in Malay")}
            </div>
          </div>
        )}
      </details>
    </div>
  );
}

export function PaperFormatSection({ notice, ...props }: Props & { notice?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const profile = props.value ?? defaults;
  const summary = [
    labels[profile.paperStyle],
    marks[profile.markNotation],
    profile.languageMode === "bilingual-en-ms" ? "English and Bahasa Melayu" : "English",
    profile.confidentialityLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <details open={open} className="min-w-0 border-t border-ed-line">
      <summary
        className="min-h-11 cursor-pointer py-3 text-sm font-semibold"
        onClick={(event) => {
          event.preventDefault();
          setOpen(!open);
        }}
      >
        Paper format
        <span className="ml-4 block text-[13px] font-normal text-ed-ink-2 wrap-anywhere">
          {summary}
        </span>
      </summary>
      {open && (
        <>
          {notice && <p className="mb-3 text-sm text-ed-ink-2">{notice}</p>}
          <PaperFormat {...props} />
        </>
      )}
    </details>
  );
}

/** The export dialog can open the paper format at its header details. */
export function useFormatPanel() {
  const [{ open, headerRequest }, set] = useState({ open: false, headerRequest: 0 });
  return {
    open,
    toggle: () => set({ open: !open, headerRequest: 0 }),
    close: () => set({ open: false, headerRequest: 0 }),
    editHeader: () => set({ open: true, headerRequest: headerRequest + 1 }),
    /** Use this as a key, so that asking again moves the focus to the header of an open panel. */
    headerRequest,
  };
}

export function ExportNote({
  children,
  action,
  onAction,
}: {
  children: ReactNode;
  action: string;
  onAction: () => void;
}) {
  return (
    <p className="mt-2 text-sm text-ed-ink-2">
      {children}{" "}
      <button
        type="button"
        className="font-medium text-ed-accent underline underline-offset-2"
        onClick={onAction}
      >
        {action}
      </button>
    </p>
  );
}

const list = new Intl.ListFormat("en", { type: "disjunction" });
export function HeaderNote({
  doc,
  view,
  edit,
}: {
  doc: { presentationProfile?: Profile; courseCode: string };
  view: PdfExportRequest["view"];
  edit: () => void;
}) {
  const profile = doc.presentationProfile;
  const meta = profile?.headerMeta;
  // The author chose to leave out a course code that is null.
  const code = printedCourseCode(profile, doc.courseCode) || meta?.courseCode === null;
  const empty = [
    !meta?.institution && "institution",
    !meta?.academicSession && "academic session",
    !code && "course code",
    !meta?.durationLabel && "duration",
    view === "questionPaper" && !meta?.instructions && "instructions",
  ].filter((name) => name !== false);
  if (!empty.length) return null;
  return (
    <ExportNote action="Add header details" onAction={edit}>
      The header has no {list.format(empty)}.
    </ExportNote>
  );
}
