import type { MarkStyle } from "../types";
const english =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const malay = "sifar satu dua tiga empat lima enam tujuh lapan sembilan sepuluh sebelas".split(" ");
export function pageWords(n: number, bm = false): string {
  if (n >= 100) return String(n);
  const t = Math.floor(n / 10),
    u = n % 10;
  const word = bm
    ? (malay[n] ??
      (t === 1 ? malay[u] + " belas" : malay[t] + " puluh" + (u ? " " + malay[u] : "")))
    : (english[n] ?? tens[t] + (u ? "-" + english[u] : ""));
  return word.toUpperCase();
}
export function duration(minutes: number, bm = false) {
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return [
    h ? h + (bm ? " jam" : h === 1 ? " hour" : " hours") : "",
    m || !h ? m + (bm ? " minit" : m === 1 ? " minute" : " minutes") : "",
  ]
    .filter(Boolean)
    .join(" ");
}
export function notation(style: MarkStyle, total: number, marks: number) {
  return style === "fraction"
    ? ["(", "/" + total + ")"]
    : style === "marks"
      ? ["(", marks === 1 ? " mark)" : " marks)"]
      : ["[", "]"];
}
const phrases = new Map([
  ["answer all four (4) questions.", "Jawab KESEMUA EMPAT (4) soalan."],
  ["write your answers in the spaces provided.", "Tulis jawapan anda dalam ruang yang disediakan."],
  ["answer all questions.", "Jawab SEMUA soalan."],
  ["answer all questions in both sections.", "Jawab semua soalan dalam kedua-dua bahagian."],
  [
    "show your working and state any assumptions you make.",
    "Tunjukkan jalan kerja anda dan nyatakan sebarang andaian yang dibuat.",
  ],
  [
    "refer to the assigned reading and use specific examples.",
    "Rujuk bahan bacaan yang ditetapkan dan gunakan contoh khusus.",
  ],
]);
export function translate(text: string) {
  return phrases.get(text.trim().toLowerCase()) ?? "";
}
