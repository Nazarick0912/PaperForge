import type { SlideThemeId } from "@paperforge/shared";

export const slideThemes = {
  "academic-clean": {
    label: "Academic Clean",
    background: "#f8fafc",
    foreground: "#0f172a",
    accent: "#4f46e5",
    divider: "#142238",
    dividerText: "#ffffff",
  },
  "slate-minimal": {
    label: "Slate Minimal",
    background: "#f1f5f9",
    foreground: "#273548",
    accent: "#64748b",
    divider: "#334155",
    dividerText: "#ffffff",
  },
  "warm-editorial": {
    label: "Warm Editorial",
    background: "#fff6e8",
    foreground: "#482b1c",
    accent: "#b45332",
    divider: "#572e24",
    dividerText: "#fff6e8",
  },
  "deep-navy": {
    label: "Deep Navy",
    background: "#101c35",
    foreground: "#f1f5ff",
    accent: "#93c5fd",
    divider: "#1b3155",
    dividerText: "#f1f5ff",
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
