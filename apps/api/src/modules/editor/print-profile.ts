import {
  assessmentMarks,
  DEFAULT_PRESENTATION_PROFILE,
  formatMarkUnits,
  printedCourseCode,
  questionLabel,
  type Assessment,
  type AssessmentPresentationProfile,
  type PdfExportRequest,
} from "@paperforge/shared";
import { escapeText } from "./content.js";

const labels = {
  paper: ["QUESTION PAPER", "KERTAS SOALAN"],
  scheme: ["MARKING SCHEME", "SKEMA PEMARKAHAN"],
  total: ["Total marks", "Jumlah markah"],
  instructions: ["Instructions", "Arahan"],
  name: ["Name", "Nama"],
  id: ["Student ID", "No. matrik"],
  trueFalse: ["True / False", "Benar / Palsu"],
  all: ["Answer all questions.", "Jawab semua soalan."],
} as const;

const english =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const malay = "sifar satu dua tiga empat lima enam tujuh lapan sembilan sepuluh sebelas".split(" ");

function pageWords(n: number, ms = false): string {
  const units = n % 10,
    t = Math.floor(n / 10);
  if (n >= 1000) return String(n);
  if (n >= 100) {
    const h = Math.floor(n / 100);
    const hundreds = ms
      ? h === 1
        ? "SERATUS"
        : pageWords(h, true) + " RATUS"
      : pageWords(h) + " HUNDRED";
    return hundreds + (n % 100 ? (ms ? " " : " AND ") + pageWords(n % 100, ms) : "");
  }
  const words = ms
    ? (malay[n] ??
      (t === 1 ? malay[units] + " belas" : malay[t] + " puluh" + (units ? " " + malay[units] : "")))
    : (english[n] ?? tens[t] + (units ? "-" + english[units] : ""));
  return words.toUpperCase();
}

export function statesAnswerRule(opening: string, offered: number, required?: number) {
  if (required === undefined) return /^\s*(?:answer\s+all|jawab\s+semua)\b/i.test(opening);
  const text = opening.trim().toUpperCase().replace(/\s+/g, " ");
  const match = text.match(/^(?:ANSWER (?:ANY )?|JAWAB (?:MANA-MANA )?)(.+)$/);
  if (!match) return false;
  const forms = (n: number) => [String(n), pageWords(n), pageWords(n, true)];
  const end = /^(?:$|[.,:;](?!\d)| (?:questions?|items?|soalan|sahaja)\b)/i;
  const count = match[1]!;
  return forms(required).some((word) => {
    if (!count.startsWith(word)) return false;
    const rest = count.slice(word.length);
    const of = rest.match(
      /^(?: (?:QUESTIONS?|ITEMS?|SOALAN))? (?:OUT OF|OF|DARIPADA) (?:THE )?(?:FOLLOWING )?(.+)$/,
    );
    if (!of) return end.test(rest);
    const total = of[1]!;
    return forms(offered).some((n) => total.startsWith(n) && end.test(total.slice(n.length)));
  });
}

function notice(p: AssessmentPresentationProfile, count?: number) {
  if (!p.includeCoverPage || !p.runningChrome.showCoverPageCount) return "";
  if (count === undefined) return '<p class="screen hint">Page count is added when you export.</p>';
  const test = p.paperStyle === "mixed-test" || p.paperStyle === "objective-test";
  const en = test ? "test" : "examination",
    ms = test ? "ujian" : "peperiksaan";
  const number = (secondary = false) => `<b>${pageWords(count, secondary)} (${count})</b>`;
  const primary = `<p>Please ensure that this ${en} paper consists of ${number()} ${count === 1 ? "page" : "pages"} of printed material before you begin the ${en}.</p>`;
  const secondary =
    p.languageMode === "en"
      ? ""
      : `<p lang="ms">[Sila pastikan bahawa kertas ${ms} ini mengandungi ${number(true)} muka surat yang bercetak sebelum anda memulakan ${ms} ini.]</p>`;
  return `<div class="notice">${primary}${secondary}</div>`;
}

export function printProfile(
  a: Assessment,
  view: PdfExportRequest["view"],
  documentCode?: string | null,
) {
  const p = a.presentationProfile ?? DEFAULT_PRESENTATION_PROFILE;
  const answers = view === "markingScheme";
  const bilingual = p.languageMode === "bilingual-en-ms";
  const academic = p.numberingStyle === "academic-nested";
  const total = formatMarkUnits(assessmentMarks(a));
  const meta = p.headerMeta ?? {};
  const courseCode = printedCourseCode(p, documentCode);
  const runningCode = meta.runningCode ?? courseCode;
  const confidential = p.confidentialityLabel ?? "";
  const pair = (en: string, ms: string) => en + (bilingual ? ` / <i lang="ms">${ms}</i>` : "");
  function label(key: keyof typeof labels) {
    const [en, ms] = labels[key];
    return pair(en, ms);
  }
  function marks(units: number) {
    const value = formatMarkUnits(units);
    const token =
      p.markNotation === "parentheses-marks"
        ? `(${value} ${units === 100 ? "mark" : "marks"})`
        : p.markNotation === "fraction-total"
          ? `(${value}/${total})`
          : `[${value}]`;
    return `<b class="marks">${token}</b>`;
  }
  function number(i: number, depth = 0) {
    if (!academic && a.kind === "quiz") return "Q" + (i + 1);
    return questionLabel(i, depth) + (academic && depth === 0 ? "." : "");
  }
  function space(units: number) {
    if (answers || p.writeInSpace === "none") return "";
    const lines = Math.min(12, 2 + Math.ceil(units / 100));
    return `<div class="space ${p.writeInSpace}">${"<div></div>".repeat(lines)}</div>`;
  }
  function instructions() {
    const primary = meta.instructions ?? [];
    const secondary = bilingual ? (meta.secondaryInstructions ?? []) : [];
    const length = Math.max(primary.length, secondary.length);
    if (!length) return "";
    const items = Array.from({ length }, (_, i) => {
      const ms = secondary[i];
      return `<li>${escapeText(primary[i] ?? "")}${ms ? `<div lang="ms">[${escapeText(ms)}]</div>` : ""}</li>`;
    });
    return `<div class="instructions"><b>${label("instructions")}</b><ol>${items.join("")}</ol></div>`;
  }
  function masthead(count?: number) {
    const title = `<h1>${escapeText(a.title)}</h1>`;
    const kind = label(answers ? "scheme" : "paper");
    const privacy = confidential ? `<div class="privacy">${escapeText(confidential)}</div>` : "";
    const candidate =
      answers || p.writeInSpace === "none"
        ? ""
        : `<div class="candidate"><span>${label("name")}</span><span>${label("id")}</span></div>`;
    const line = (value?: string, cls = "") =>
      value ? `<div class="${cls}">${escapeText(value)}</div>` : "";
    if (
      !p.includeCoverPage &&
      p.paperStyle === "standard" &&
      Object.values(meta).every((detail) => detail === null)
    )
      return (
        privacy +
        `<header class="standard"><div><span>${kind} · ${label("total")}</span><b>[${total}]</b></div>${line(courseCode, "course")}${title}</header>` +
        candidate
      );
    const course = [courseCode, meta.courseTitle].filter(Boolean).join(" – ");
    const duration = meta.durationLabel ? "Duration : " + meta.durationLabel : "";
    const secondary =
      bilingual && meta.secondaryDurationLabel
        ? `<div lang="ms">(Masa : ${escapeText(meta.secondaryDurationLabel)})</div>`
        : "";
    const head = `<div class="masthead">
    ${line(meta.institution, "institution")}${line(meta.facultyOrSchool)}
    ${title}${line(meta.academicSession)}${line(course, "course")}
    ${line(duration, "duration")}${secondary}
    <div class="kind">${kind}</div><div>${label("total")} : <b>${total}</b></div>
   </div>`;
    return privacy + head + candidate + (answers ? "" : notice(p, count) + instructions());
  }
  function simulatedHeader() {
    const { showPageNumbers, pageNumberStyle } = p.runningChrome;
    const page = showPageNumbers ? (pageNumberStyle === "plain" ? "2" : "- 2 -") : "";
    return `<div class="screen running"><span class="privacy">${escapeText(confidential)}</span><span>${page}</span><span>${escapeText(runningCode)}</span></div>`;
  }
  return {
    p,
    answers,
    academic,
    marks,
    number,
    space,
    label,
    pair,
    masthead,
    simulatedHeader,
    confidential,
    runningCode,
  };
}

export type PrintProfile = ReturnType<typeof printProfile>;
