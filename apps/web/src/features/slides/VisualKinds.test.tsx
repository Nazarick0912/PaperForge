import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  slidePresentation,
  SlideSchema,
  type SlideDiagram,
  type SlideVisual,
} from "@paperforge/shared";
import { SlidePreview } from "../../components/studio/SlidePreview";
import type { SlideDoc } from "../../lib/workspace";
import { Canvas } from "./Canvas";
import { changeLayout, editableSlide, previewSlide } from "./deck";
import { unlinkedLabels } from "./visualHelpers";

const base = { id: crypto.randomUUID(), title: "Growth", sourceReferences: [] };
const withVisual = (visual: SlideVisual): SlideDoc => ({
  ...base,
  layout: "titleAndContent",
  body: "Compare the two.",
  visual,
});
const chart = {
  kind: "chart",
  chartType: "line",
  title: "Time by size",
  yLabel: "Time (ms)",
  categories: ["1,000", "2,000"],
  series: [
    { name: "Merge", values: [1.2, 2.6] },
    { name: "Insertion", values: [3.1, 12.4], approximate: true },
  ],
} satisfies SlideVisual;
const network = {
  kind: "diagram",
  structure: "network",
  directed: false,
  labels: ["A", "B", "C"],
  links: [
    { from: 0, to: 1, label: "4" },
    { from: 1, to: 2, label: "7" },
  ],
} satisfies SlideVisual;

function open(initial: SlideDoc) {
  let current = initial;
  function Harness() {
    const [slide, setSlide] = useState(initial);
    return (
      <Canvas
        slide={slide}
        theme="academic-clean"
        update={(change) => {
          current = change(current);
          setSlide(current);
        }}
      />
    );
  }
  render(<Harness />);
  return () => (current as Extract<SlideDoc, { visual?: SlideVisual }>).visual;
}
const phone = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("639px"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

afterEach(() => vi.unstubAllGlobals());

describe("charts", () => {
  it("edits titles, categories, values and series on the slide", () => {
    const visual = open(withVisual(chart));
    click("Edit chart");
    expect(field("Series 1, category 2").closest("article")).toBeTruthy();
    fill("Chart title", "Sorting time");
    fill("X-axis label", "Items");
    fill("Category 2", "4,000");
    fill("Series 1, category 2", "5.5");
    expect(visual()).toMatchObject({
      title: "Sorting time",
      xLabel: "Items",
      yLabel: "Time (ms)",
      categories: ["1,000", "4,000"],
      series: [{ name: "Merge", values: [1.2, 5.5] }, chart.series[1]],
    });

    fireEvent.change(field("Series"), { target: { value: "1" } });
    fill("Series 2, category 1", "-3");
    fill("Series 2 name", "Bubble");
    fireEvent.click(field("Approximate"));
    fireEvent.change(field("Chart type"), { target: { value: "bar" } });
    expect(visual()).toMatchObject({ chartType: "bar" });
    expect((visual() as typeof chart).series[1]).toEqual({ name: "Bubble", values: [-3, 12.4] });

    click("Add category");
    // The new category goes after the selected one and becomes the selection.
    expect((visual() as typeof chart).categories).toEqual(["1,000", "Category 3", "4,000"]);
    click("Remove category 2");
    click("Add series");
    expect((visual() as typeof chart).series.map((s) => s.values.length)).toEqual([2, 2, 2]);
    click("Remove series 3");
    expect((visual() as typeof chart).series.map((s) => s.name)).toEqual(["Merge", "Bubble"]);
    expect((visual() as typeof chart).categories).toEqual(["1,000", "4,000"]);
  });

  it("keeps an unfinished number as a draft and says what is missing", () => {
    const visual = open(withVisual(chart));
    click("Edit chart");
    fill("Series 1, category 1", "");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number for every value.");
    expect(visual()).toEqual(chart);
    fill("Series 1, category 1", "1.5");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(visual()).toMatchObject({ series: [{ values: [1.5, 2.6] }, {}] });
    fill("Series 1 name", "");
    expect(screen.getByRole("alert")).toHaveTextContent("Name every series.");
    click("Revert");
    expect(field("Series 1 name")).toHaveValue("Merge");
  });

  it("edits every part of a chart in the phone sheet", () => {
    phone();
    const visual = open(withVisual(chart));
    click("Edit chart");
    const sheet = screen.getByRole("region", { name: "Edit chart" });
    fireEvent.change(within(sheet).getByLabelText("Chart type"), { target: { value: "curve" } });
    fill("Y-axis label", "Milliseconds");
    fill("Series 2 name", "Selection");
    fill("Category 1", "500");
    fill("Series 2, category 2", "9");
    expect(visual()).toMatchObject({
      chartType: "curve",
      yLabel: "Milliseconds",
      categories: ["500", "2,000"],
      series: [{}, { name: "Selection", values: [3.1, 9], approximate: true }],
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add category" }));
    expect(within(sheet).getByLabelText("Category 3")).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "Remove series 1" }));
    expect((visual() as typeof chart).series).toHaveLength(1);
    fill("Category 1", "");
    expect(screen.getByRole("alert")).toHaveTextContent("Name every category.");
  });

  it("puts the chart's data first in the phone sheet and folds the rest away", () => {
    phone();
    open(withVisual(chart));
    click("Edit chart");
    const sheet = screen.getByRole("region", { name: "Edit chart" });
    const details = sheet.querySelector("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(details.querySelector("summary")).toHaveTextContent("Axis labels and series");
    // The type and title share a row, and only a few rows come before the values.
    const row = field("Chart type").closest(".grid-cols-2");
    expect(row).toContainElement(field("Chart title"));
    for (const name of ["Chart type", "Chart title", "Series 1 name", "Series 1, category 1"])
      expect(details).not.toContainElement(field(name));
    for (const name of ["Add category", "Add series", "Remove category 1", "Done"])
      expect(details).not.toContainElement(within(sheet).getByRole("button", { name }));
    for (const name of ["X-axis label", "Y-axis label"])
      expect(details).toContainElement(field(name));
    expect(within(details).getAllByLabelText("Approximate")).toHaveLength(2);
    // The frame around the chart and its handles stay outside the sheet.
    expect(document.querySelectorAll('article [data-role="visual"] .slide-handle')).toHaveLength(8);
    expect(sheet.querySelector(".slide-handle")).toBeNull();
  });

  it.each([[[-10, 20]], [[-10, -20]], [[-0.5, 40]], [[20, 0]]])(
    "keeps the value fields of %j clear of the category fields",
    (values) => {
      for (const labels of [{}, { title: "Growth", xLabel: "Plot", yLabel: "Change (%)" }]) {
        const visual: SlideVisual = {
          kind: "chart",
          chartType: "bar",
          categories: ["Sand", "Loam"],
          series: [{ name: "Change", values }],
          ...labels,
        };
        const { unmount } = render(
          <Canvas slide={withVisual(visual)} theme="academic-clean" update={() => {}} />,
        );
        click("Edit chart");
        const place = (name: string) => {
          const { top, height } = field(name).style;
          const size = (text: string) => Number(/[\d.]+/u.exec(text)![0]);
          return { top: size(top), bottom: size(top) + size(height) };
        };
        for (const c of [1, 2]) {
          const value = place(`Series 1, category ${c}`);
          expect(value.bottom).toBeLessThan(place(`Category ${c}`).top);
          expect(value.top).toBeGreaterThanOrEqual(place("Chart title").bottom);
        }
        unmount();
      }
    },
  );

  it("describes the chart and marks approximate values in the preview", () => {
    const slide = SlideSchema.parse(previewSlide(withVisual(chart)));
    render(<SlidePreview slide={slide} theme="deep-navy" number={1} />);
    const picture = screen.getByRole("img", { name: /Time by size/ });
    expect(picture).toHaveAccessibleName(expect.stringContaining("12.4"));
    expect(screen.getByText("Insertion (approximate)")).toBeVisible();
    expect(screen.getByText("Time (ms)")).toBeVisible();
  });
});

describe("diagram links", () => {
  it("offers the reverse link only in a directed network", () => {
    expect(unlinkedLabels(network, 1)).toEqual([]);
    const directed = { ...network, directed: true };
    expect(unlinkedLabels(directed, 1)).toEqual([0]);
    expect(unlinkedLabels(directed, 0)).toEqual([2]);
  });

  it("adds, labels, points and removes network links", () => {
    const visual = open(withVisual(network));
    act(() => field("Label 1").focus());
    expect(field("Label of link 1")).toHaveValue("4");
    fill("Label of link 1", "5 km");
    act(() => field("Label 3").focus());
    // The link controls follow the selected label.
    expect(field("Label of link 2")).toHaveValue("7");
    fireEvent.change(field("Link label 3 to"), { target: { value: "0" } });
    fill("Label of link 3", "2");
    expect(visual()).toMatchObject({
      links: [
        { from: 0, to: 1, label: "5 km" },
        { from: 1, to: 2, label: "7" },
        { from: 2, to: 0, label: "2" },
      ],
    });
    fireEvent.click(field("Arrows"));
    // Links point by default, so this only drops the exception.
    expect(field("Arrows")).toBeChecked();
    expect(visual()).not.toHaveProperty("directed");
    click("Remove link 3");
    expect((visual() as typeof network).links).toHaveLength(2);
  });

  it("edits links in the phone sheet", () => {
    phone();
    const visual = open(withVisual(network));
    click("Edit diagram");
    fill("Label of link 2", "9");
    // Every label keeps a link, so only the spare one can go.
    expect(screen.getByRole("button", { name: "Remove link 1" })).toBeDisabled();
    act(() => field("Label 1").focus());
    fireEvent.change(field("Link label 1 to"), { target: { value: "2" } });
    click("Remove link 1");
    expect(visual()).toMatchObject({
      links: [
        { from: 1, to: 2, label: "9" },
        { from: 0, to: 2 },
      ],
    });
  });

  it("keeps labels first in the phone sheet and opens the links only for a network", () => {
    phone();
    const tree = {
      kind: "diagram",
      structure: "hierarchy",
      labels: ["Camp", "North", "South", "East"],
      links: [0, 0, 1].map((from, i) => ({ from, to: i + 1 })),
    } satisfies SlideVisual;
    const visual = open(withVisual(tree));
    click("Edit diagram");
    const sheet = screen.getByRole("region", { name: "Edit diagram" });
    const details = () => sheet.querySelector("details")!;
    expect(details()).not.toHaveAttribute("open");
    expect(details().querySelector("summary")).toHaveTextContent("Parents, links and arrows");
    expect(field("Structure").closest(".grid")!.parentElement).toContainElement(
      within(sheet).getByRole("button", { name: "Add label" }),
    );
    for (const name of ["Structure", "Label 1", "Label 4"])
      expect(details()).not.toContainElement(field(name));
    for (const name of ["Parent of label 4", "Label of link 3", "Arrows"])
      expect(details()).toContainElement(field(name));
    expect(screen.queryByLabelText("Parent of label 1")).toBeNull();

    fireEvent.change(field("Parent of label 4"), { target: { value: "2" } });
    fill("Label of link 3", "2 km");
    expect((visual() as SlideDiagram).links).toEqual([
      { from: 0, to: 1 },
      { from: 0, to: 2 },
      { from: 2, to: 3, label: "2 km" },
    ]);

    fireEvent.change(field("Structure"), { target: { value: "network" } });
    expect(details()).toHaveAttribute("open");
    expect(details().querySelector("summary")).toHaveTextContent("Links and arrows");
    fireEvent.change(field("Structure"), { target: { value: "process" } });
    expect(details()).not.toHaveAttribute("open");
  });

  it.each(["process", "hierarchy", "cycle", "network", "timeline", "comparison"])(
    "keeps a valid diagram when changed to %s",
    (structure) => {
      const four = {
        ...network,
        labels: ["1998", "2004", "2011", "2020"],
        links: [0, 1, 2].map((from) => ({ from, to: from + 1 })),
      };
      const visual = open(withVisual(four));
      act(() => field("Label 1").focus());
      fireEvent.change(field("Structure"), { target: { value: structure } });
      expect(visual()).toMatchObject({ structure });
      expect(screen.queryByRole("alert")).toBeNull();
      expect([...(visual() as typeof network).labels].sort()).toEqual(four.labels);
      expect(SlideSchema.safeParse(previewSlide(withVisual(visual()!))).success).toBe(true);
    },
  );

  it("draws link labels where the shared layout puts them", () => {
    const slide = SlideSchema.parse(previewSlide(withVisual(network)));
    render(<SlidePreview slide={slide} theme="academic-clean" number={1} />);
    const drawn = slidePresentation
      .layout(slide, "academic-clean")
      .flatMap((page) => page.visual ?? []);
    expect(drawn).toHaveLength(1);
    expect(screen.getByText("4")).toBeVisible();
    expect(screen.getByText("7")).toBeVisible();
  });
});

describe("callouts", () => {
  const paragraph = (text: string) => ({
    type: "paragraph" as const,
    inlines: [{ type: "text" as const, text }],
  });

  it("makes the first line the statement and keeps the rest and the visual", () => {
    const slide: SlideDoc = {
      ...base,
      layout: "titleAndContent",
      body: "A graph is a set of nodes.\nEdges join them.",
      visual: network,
    };
    const callout = changeLayout(slide, "callout");
    expect(callout).toMatchObject({
      layout: "callout",
      statement: "A graph is a set of nodes.",
      explanation: "Edges join them.",
      visual: network,
    });
    const back = changeLayout(callout, "titleAndContent");
    expect(back).toMatchObject({
      body: "A graph is a set of nodes.\nEdges join them.",
      visual: network,
    });
    expect(changeLayout(callout, "title")).not.toHaveProperty("visual");
    expect(SlideSchema.safeParse(previewSlide(callout)).success).toBe(true);
  });

  it("opens the statement and explanation for editing and previews both", () => {
    const slide = SlideSchema.parse({
      ...base,
      layout: "callout",
      statement: "Energy is conserved.",
      explanation: { blocks: [paragraph("It only changes form.")] },
    });
    const { unmount } = render(
      <Canvas slide={editableSlide(slide)} theme="deep-navy" update={() => {}} />,
    );
    expect(screen.getByRole("textbox", { name: "Callout statement" })).toHaveTextContent(
      "Energy is conserved.",
    );
    expect(screen.getByRole("textbox", { name: "Explanation" })).toHaveTextContent(
      "It only changes form.",
    );
    unmount();
    render(<SlidePreview slide={slide} theme="deep-navy" number={2} />);
    expect(screen.getByText("Energy is conserved.")).toBeVisible();
    expect(screen.getByText("It only changes form.")).toBeVisible();
  });
});
