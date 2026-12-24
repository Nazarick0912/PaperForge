import type { PrintProfile } from "./print-profile.js";

// CSS escapes must also keep HTML's raw-text parser from seeing a closing style tag.
export function cssString(value: string) {
  return (
    '"' +
    value.replace(
      /["'\\<>\p{Cc}\p{Zl}\p{Zp}]/gu,
      (c) => "\\" + c.codePointAt(0)!.toString(16) + " ",
    ) +
    '"'
  );
}

export function pageStyle({ p, answers, confidential, runningCode }: PrintProfile, count?: number) {
  const { showPageNumbers, pageNumberStyle, showContinuationMarker } = p.runningChrome;
  const dashed = pageNumberStyle === "dashed";
  const marker = showContinuationMarker && count !== undefined;
  const fixed = (name: string, symbol: (page: number) => string) =>
    "@counter-style " +
    name +
    "{system:fixed;symbols:" +
    Array.from({ length: count ?? 0 }, (_, i) => cssString(symbol(i + 1))).join(" ") +
    "}";
  const numbers = !showPageNumbers
    ? "none"
    : !dashed
      ? "counter(page)"
      : count
        ? "counter(page,folio)"
        : '"- " counter(page) " -"';
  const footer =
    [
      marker ? "counter(page,continuation)" : "",
      marker && confidential ? '"\\a "' : "",
      confidential ? cssString(confidential) : "",
    ]
      .filter(Boolean)
      .join(" ") || "none";
  const privacy = "font-weight:bold;text-decoration:underline;";
  // Chromium won't reliably wrap unbroken words in page margin boxes.
  const lines = (text: string) => text.match(/.{1,40}/gu)?.join("\n") ?? "";
  const size = (s: string) => Math.min(11, 200 / Math.min(40, Math.max(1, s.length))) + "pt";
  return `
 ${count && dashed && showPageNumbers ? fixed("folio", (i) => (i === 1 ? "" : "- " + i + " -")) : ""}
 ${marker ? fixed("continuation", (i) => (i > 1 && i < count ? "..." + (i + 1) + "/-" : "")) : ""}
 @page {
   size:210mm 297mm;margin:20mm 18mm 22mm;
   font:11pt/1.4 "Times New Roman",serif;
   @top-left {content:${cssString(confidential)};${privacy}font-size:${size(confidential)};width:43%;overflow-wrap:anywhere}
   @top-center {content:${numbers};width:14%}
   @top-right {content:${cssString(lines(runningCode))};width:43%;white-space:pre;line-height:1.15;font-size:${size(runningCode)}}
   @bottom-left {content:${answers ? '"Marking scheme"' : "none"};font-weight:bold}
   @bottom-right {content:${footer};white-space:pre;line-height:1.6;${confidential ? privacy : ""}font-size:${size(confidential)}}
 }
 @page:first {
   @top-left {content:none} @top-center {content:none} @top-right {content:none}
   @bottom-left {content:none} @bottom-right {content:none}
 }`;
}

export const printStyle = `
*{box-sizing:border-box}
body{margin:0;color:#141414;font:12pt/1.4 "Times New Roman",serif;overflow-wrap:anywhere;orphans:3;widows:3}
.screen{display:none}
.cover{break-after:page}
.privacy{font-weight:bold;text-decoration:underline}
div.privacy{margin-bottom:4mm}
[lang=ms]{font-weight:400;font-style:italic}
h1,h2,p,li,ul,ol{margin:0}
h1{font-size:16pt}
h2{font-size:14pt;margin:4mm 0 1mm}
.standard div:first-child{display:flex;justify-content:space-between}
.standard h1{font-size:21pt;margin:3mm 0;border-bottom:2px solid;padding-bottom:4mm}
.masthead{padding:3mm 0;text-align:center;border-block:1px solid}
.masthead>*+h1,.course,.duration,.kind{margin-top:2mm}
.institution{font-size:14pt;letter-spacing:.065em;text-transform:uppercase;font-weight:bold}
.course{font-size:14pt;font-weight:bold}
.kind{font-weight:bold;letter-spacing:.04em}
.cover .masthead{padding:9mm 0}
.cover .masthead>*+h1,.cover :is(.duration,.course,.kind){margin-top:6mm}
.notice,.instructions,.hint,.candidate{margin-top:4mm}
.cover :is(.notice,.instructions,.hint,.candidate){margin-top:9mm}
.instructions>b{display:block;text-decoration:underline;break-after:avoid}
.instructions li{margin-top:2mm;break-inside:avoid}
.candidate{margin-bottom:2mm;display:grid;grid-template-columns:1.2fr 1fr;gap:7mm;border:1px solid;padding:4mm;font-size:11pt;break-inside:avoid}
.candidate span{display:flex;align-items:baseline;gap:1mm}
.candidate span::after{content:"";flex:1;border-bottom:1px dotted}
header,.stem,.criterion,.masthead,aside,.space,section:where(:has(>.space)){break-inside:avoid}
header,.intro,.stem:has(+aside),.stem:has(+.space){break-after:avoid}
header,.stem{padding-block:2mm}
p,li{white-space:pre-wrap}
p+p,li+li,ul,ol{margin-top:1mm}
ol,ul{padding-left:7mm}
.row,.criterion{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4mm}
.long{break-inside:auto}
.long>.row,.criterion.long,.long .marks{display:block}
.marks{align-self:end;text-align:right;white-space:nowrap;overflow-wrap:normal}
.stem{padding-left:10mm}
.question-number{display:block;height:0;margin-left:-10mm;width:9mm;white-space:nowrap}
section:nth-of-type(n+100)>.stem{padding-left:13mm}
section:nth-of-type(n+100)>.stem .question-number{margin-left:-13mm;width:12mm}
.nested{margin-left:10mm}
.nested .nested .stem{padding-left:14mm}
.nested .nested .question-number{margin-left:-14mm;width:13mm}
.space,aside{margin:0 0 3mm 10mm}
.nested .nested :is(.space,aside){margin-left:14mm}
.space>div{height:8mm;break-inside:avoid}
.ruled>div{border-bottom:.5pt solid #999}
.compact>div{height:5mm}
aside{padding:2mm 3mm 2mm 4mm;border-left:2px solid #747b80;background:#f6f7f8}
.answer-label+p{display:inline;margin-left:2mm}
.criterion{margin-top:1mm}
.literal-answer{white-space:break-spaces}
code{display:inline-block;max-width:100%;padding:0 .25em;border-radius:2px;background:#eceef0;font:.88em/1.3 "Courier New","Liberation Mono",monospace;font-weight:inherit;font-style:inherit}
code.flow{display:inline}
.listing{margin:2mm 0;white-space:normal;font:10.5pt/1.35 "Courier New","Liberation Mono",monospace;tab-size:4}
.listing code{display:block;min-height:1lh;background:none;padding:0 0 0 4ch;text-indent:-4ch;font:inherit;white-space:break-spaces;orphans:2;widows:2}
.listing span{display:inline-block;vertical-align:top;max-width:100%;text-indent:0}
.listing:not(:has(>:nth-child(7))){break-inside:avoid}
.listing code:first-child{break-after:avoid}
.listing code:last-child{break-before:avoid}
.error{color:#972525}
.katex-display{margin:2mm 0;white-space:normal}
.katex{display:inline-block;max-width:100%}
@media print{
 main:has(>.masthead:first-child){padding-top:1mm}
 .response{display:inline-block;width:100%;vertical-align:top}
 .response>.space,.nested .nested .response>.space{margin-left:0}
 .katex{width:max-content;max-width:none}
 .katex-display>.katex{margin-inline:auto}
}
@media screen{
 html{background:#e2e8f0}
 body{width:min(100%,210mm);margin:0 auto}
 .sheet{min-height:297mm;padding:20mm 18mm 22mm;background:white}
 .sheet+.sheet{margin-top:6mm}
 .running{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:4mm;text-align:center;margin:-13mm 0 7mm;font-size:11pt}
 .running span:first-child{text-align:left}
 .running span:last-child{text-align:right}
 .running span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
 .hint{display:block;color:#485566;font-style:italic}
 .katex{overflow-x:auto;vertical-align:middle}
 @supports(zoom:calc(1px / 1px)){body{width:210mm;zoom:min(1,calc((100vw - 24px) / 210mm))}}
}
`;
