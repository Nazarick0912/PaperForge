import type { SlideThemeId } from "@paperforge/shared";

const georgia = { label: "Georgia", family: 'Georgia, "Times New Roman", serif' };
const arial = { label: "Arial", family: "Arial, Helvetica, sans-serif" };
const trebuchet = { label: "Trebuchet MS", family: '"Trebuchet MS", Arial, sans-serif' };
const segoe = { label: "Segoe UI", family: '"Segoe UI", Arial, sans-serif' };

export const slideThemes = {
  "academic-clean": {
    label: "Academic Clean",
    background: "#ffffff",
    foreground: "#152346",
    accent: "#4338ca",
    divider: "#1d2b53",
    dividerText: "#ffffff",
    heading: georgia,
    body: arial,
  },
  "slate-minimal": {
    label: "Slate Minimal",
    background: "#edf3f4",
    foreground: "#253438",
    accent: "#2d746d",
    divider: "#294640",
    dividerText: "#effaf7",
    heading: arial,
    body: arial,
  },
  "warm-editorial": {
    label: "Warm Editorial",
    background: "#fff2e1",
    foreground: "#492719",
    accent: "#b75035",
    divider: "#67352a",
    dividerText: "#fff4e3",
    heading: georgia,
    body: trebuchet,
  },
  "deep-navy": {
    label: "Deep Navy",
    background: "#0b1832",
    foreground: "#edf5ff",
    accent: "#86d7fa",
    divider: "#142b52",
    dividerText: "#edf5ff",
    heading: trebuchet,
    body: segoe,
  },
} satisfies Record<
  SlideThemeId,
  {
    label: string;
    background: string;
    foreground: string;
    accent: string;
    divider: string;
    dividerText: string;
    heading: { label: string; family: string };
    body: { label: string; family: string };
  }
>;

export const slideTextSizes = {
  standard: { label: "Standard", titlePt: 40, bodyPt: 24 },
  large: { label: "Large", titlePt: 48, bodyPt: 30 },
} as const;

export type SlideTextSize = keyof typeof slideTextSizes;
