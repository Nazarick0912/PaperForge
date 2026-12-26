import { posix } from "node:path";
import { SlideThemeIdSchema } from "@paperforge/shared";
import JSZip from "jszip";
import { expect, it } from "vitest";

import { exportSlideDeck } from "../src/modules/slides/pptx-export.js";
import { finishPackage } from "../src/modules/slides/pptx-package.js";
import { savedDeck } from "./helpers/saved-slide-deck.js";

const manifest = "[Content_Types].xml";
const read = (zip: JSZip, name: string) => zip.file(name)!.async("string");
const partNames = (xml: string) =>
  [...xml.matchAll(/<Override\b[^>]*\sPartName="([^"]*)"/g)].map(([, name]) => name!);

it.each(SlideThemeIdSchema.options)(
  "declares only parts that a multi-slide %s deck contains",
  async (theme) => {
    const zip = await JSZip.loadAsync(await exportSlideDeck(savedDeck(theme)));
    const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
    expect(slides.length).toBeGreaterThan(3);

    const names = partNames(await read(zip, manifest));
    expect(names.filter((name) => !name.startsWith("/") || !zip.file(name.slice(1)))).toEqual([]);
    expect(names.filter((name) => name.includes("slideMaster"))).toEqual([
      "/ppt/slideMasters/slideMaster1.xml",
    ]);
    expect(zip.file(/^ppt\/slideMasters\/[^/]+\.xml$/).map(({ name }) => name)).toEqual([
      "ppt/slideMasters/slideMaster1.xml",
    ]);
    for (const { name } of slides) expect(names).toContain(`/${name}`);

    // No part still points at a master that was never written.
    const targets = await Promise.all(
      zip.file(/\.rels$/).map(async ({ name }) => {
        const folder = posix.join("/", posix.dirname(name), "..");
        return [...(await read(zip, name)).matchAll(/\sTarget="([^"]*slideMaster[^"]*)"/g)].map(
          ([, target]) => posix.resolve(folder, target!),
        );
      }),
    );
    expect([...new Set(targets.flat())]).toEqual(["/ppt/slideMasters/slideMaster1.xml"]);
  },
);

it("drops only the overrides of missing parts, however they are written", async () => {
  const kept = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default ContentType="image/png" Extension="png"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="a/master+xml"/>',
    '<Override ContentType="a/slide+xml" PartName="/ppt/slides/slide1.xml"/>',
    "<Override ContentType='a/theme+xml' PartName='/ppt/theme/theme1.xml'></Override>",
    // Package part names ignore case.
    '<Override PartName="/docProps/App.xml" ContentType="a/app+xml" />',
    "</Types>",
  ];
  const missing = [
    '<Override PartName="/ppt/slideMasters/slideMaster2.xml" ContentType="a/master+xml"/>',
    '<Override ContentType="a/master+xml" PartName="/ppt/slideMasters/slideMaster3.xml"/>',
    "<Override ContentType='a/master+xml'\n  PartName = '/ppt/slideMasters/slideMaster4.xml' />",
    '<Override PartName="/ppt/slideMasters/slideMaster5.xml" ContentType="a/b"></Override>',
    '<Override PartName="/ppt/slideMasters/slideMaster11.xml" ContentType="a/b">\n</Override>',
    // A folder is not a part.
    '<Override PartName="/ppt/embeddings" ContentType="a/b"/>',
    '<Override PartName="/ppt/embeddings/" ContentType="a/b"/>',
  ];
  const zip = new JSZip();
  // Missing entries sit before, between and after the valid ones.
  zip.file(manifest, kept.map((line, i) => (missing[i - 2] ?? "") + line).join(""));
  zip.folder("ppt/embeddings");
  for (const name of [
    "ppt/slideMasters/slideMaster1.xml",
    "ppt/slides/slide1.xml",
    "ppt/theme/theme1.xml",
    "docProps/app.xml",
  ])
    zip.file(name, "<x/>");

  const finished = await finishPackage(await zip.generateAsync({ type: "arraybuffer" }), {
    anchors: new Map(),
    colors: {},
    layouts: {},
  });
  expect(await read(await JSZip.loadAsync(finished), manifest)).toBe(kept.join(""));
});
