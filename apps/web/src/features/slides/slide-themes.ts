import type { SlideThemeId } from "@paperforge/shared";

export const slideThemes = {
  "academic-clean": {
    label: "Academic Clean",
    background: "#ffffff",
    foreground: "#152346",
    accent: "#4338ca",
    divider: "#1d2b53",
    dividerText: "#ffffff",
  },
  "slate-minimal": {
    label: "Slate Minimal",
    background: "#edf3f4",
    foreground: "#253438",
    accent: "#2d746d",
    divider: "#294640",
    dividerText: "#effaf7",
  },
  "warm-editorial": {
    label: "Warm Editorial",
    background: "#fff2e1",
    foreground: "#492719",
    accent: "#b75035",
    divider: "#67352a",
    dividerText: "#fff4e3",
  },
  "deep-navy": {
    label: "Deep Navy",
    background: "#0b1832",
    foreground: "#edf5ff",
    accent: "#86d7fa",
    divider: "#142b52",
    dividerText: "#edf5ff",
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
  }
>;
