import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { slidePresentation, SlideDeckSchema } from "@paperforge/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { asTestOwner, testAuth } from "./helpers/auth.js";

let root: string;
let persistence: ReturnType<typeof openLocalPersistence>;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "paperforge-slides-api-"));
  persistence = openLocalPersistence(root);
  asTestOwner(persistence, () =>
    persistence.repositories.sources.save(createServiceFixtures().sources.instructional),
  );
});

afterEach(() => {
  persistence.close();
  rmSync(root, { recursive: true, force: true });
});

const localHost = { host: "127.0.0.1:3000" };
const jsonHeaders = {
  ...localHost,
  origin: "http://127.0.0.1:3000",
  "X-PaperForge-Intent": "slide-authoring",
  "Content-Type": "application/json; charset=utf-8",
};

function appWithDecks() {
  return createApp(parseEnv({ NODE_ENV: "production" }), {
    auth: testAuth(persistence.repositories),
    slideDecks: persistence.repositories.slideDecks,
  });
}

describe("Slide deck persistence routes", () => {
  it("retains a legacy deck with a dangling source across reopen and a rejected edit", async () => {
    const { deck } = createServiceFixtures().slides;
    deck.sourceReferences = [{ documentId: crypto.randomUUID() }];
    const ownerId = testAuth(persistence.repositories).user.id;
    persistence.close();
    {
      using db = new DatabaseSync(openPrivateStorage(root).databasePath);
      db.prepare("INSERT INTO slide_decks (id, payload, owner_user_id) VALUES (?, ?, ?)").run(
        deck.id,
        JSON.stringify(deck),
        ownerId,
      );
    }
    persistence = openLocalPersistence(root);
    const app = appWithDecks();
    const url = `/api/v1/slides/${deck.id}`;
    const response = await app.request(url, {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify({ ...deck, title: "Rejected edit" }),
    });
    expect(response.status).toBe(409);
    const reopened = await app.request(url, { headers: localHost });
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toEqual(deck);
  });

  it.each(["deck", "section", "slide", "segment"] as const)(
    "rejects an invalid %s reference and preserves the saved deck",
    async (level) => {
      const { slides, sources } = createServiceFixtures();
      const deck = slides.deck;
      asTestOwner(persistence, () => persistence.repositories.slideDecks.save(deck));
      const edited = { ...structuredClone(deck), title: "Rejected update" };
      const section = edited.sections[0]!;
      const slide = section.slides[0]!;
      const node = level === "deck" ? edited : level === "section" ? section : slide;
      node.sourceReferences = [
        level === "segment"
          ? { documentId: sources.instructional.id, segmentId: crypto.randomUUID() }
          : { documentId: crypto.randomUUID() },
      ];

      const response = await appWithDecks().request(`/api/v1/slides/${deck.id}`, {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify(edited),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: { code: "HTTP_ERROR", message: expect.stringContaining("Regenerate the draft") },
      });
      expect(
        asTestOwner(persistence, () => persistence.repositories.slideDecks.get(deck.id)),
      ).toEqual(deck);
    },
  );

  it.each([
    ["timeline", ["Launch", "Landing"], [{ from: 0, to: 0 }]],
    ["network", ["A", "B", "C"], [{ from: 0, to: 1 }]],
  ])("answers 400 for a resized %s with broken links", async (structure, labels, links) => {
    const deck = createServiceFixtures().slides.deck;
    const [section] = deck.sections;
    const slide = {
      id: crypto.randomUUID(),
      title: "Resized",
      layout: "titleAndContent",
      body: { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Text" }] }] },
      sourceReferences: section!.slides[0]!.sourceReferences,
      visual: { kind: "diagram", structure, labels, links },
      boxes: { visual: { x: 60, y: 82, width: 840, height: 372 } },
    };
    const response = await appWithDecks().request(`/api/v1/slides/${deck.id}`, {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify({ ...deck, sections: [{ ...section, slides: [slide] }] }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("saves, reloads and exports a visual without body text, but not an empty slide", async () => {
    const { deck } = createServiceFixtures().slides;
    const [section] = deck.sections;
    const led = {
      id: randomUUID(),
      layout: "titleAndContent" as const,
      title: "Lanterns by metal",
      sourceReferences: [],
      body: { blocks: [] },
    };
    const visual = { kind: "table", header: ["Metal", "Lanterns"], rows: [["Tin", "12"]] };
    const url = `/api/v1/slides/${deck.id}`;
    const save = (slide: object) =>
      appWithDecks().request(url, {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({ ...deck, sections: [{ ...section, slides: [slide] }] }),
      });
    expect((await save({ ...led, visual })).status).toBe(200);
    expect((await save(led)).status).toBe(400);
    const saved = await appWithDecks().request(url, { headers: localHost });
    expect(SlideDeckSchema.parse(await saved.json()).sections[0]!.slides).toStrictEqual([
      { ...led, visual },
    ]);
    const exported = await appWithDecks().request(`${url}/export.pptx`, { headers: localHost });
    expect(exported.status).toBe(200);
  });

  it("saves, updates, and reloads the same deck from a new SQLite connection", async () => {
    const { slides } = createServiceFixtures();
    const deck = slides.deck;
    const url = `/api/v1/slides/${deck.id}`;
    const app = appWithDecks();
    const edited = { ...deck, title: "Edited slide deck" };

    const original = await app.request(url, {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify(deck),
    });
    expect(original.status).toBe(200);
    const saved = await app.request(url, {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify(edited),
    });
    expect(saved.status).toBe(200);
    expect(SlideDeckSchema.parse(await saved.json()).title).toBe(edited.title);

    persistence.close();
    persistence = openLocalPersistence(root);
    const reopened = await appWithDecks().request(`/api/v1/slides/${deck.id.toUpperCase()}`, {
      headers: localHost,
    });
    expect(reopened.status).toBe(200);
    expect(reopened.headers.get("cache-control")).toBe("no-store");
    expect(await reopened.json()).toStrictEqual(JSON.parse(JSON.stringify(edited)));
  });

  it("returns structured errors for invalid links, missing decks, and unsuccessful saves without overwriting stored content", async () => {
    const { slides } = createServiceFixtures();
    const deck = slides.deck;
    const url = `/api/v1/slides/${deck.id}`;
    const app = appWithDecks();

    const invalidID = await app.request("/api/v1/slides/no-deck-id", { headers: localHost });
    expect(invalidID.status).toBe(400);
    expect(await invalidID.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    const missing = await app.request(url, { headers: localHost });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
    asTestOwner(persistence, () => persistence.repositories.slideDecks.save(deck));

    for (const [body, contentType, code] of [
      ["{", "application/json", "INVALID_JSON"],
      [JSON.stringify({ ...deck, sections: [] }), "application/json", "VALIDATION_ERROR"],
      [
        JSON.stringify({ ...deck, id: crypto.randomUUID() }),
        "application/json",
        "VALIDATION_ERROR",
      ],
      [JSON.stringify(deck), "text/plain", "VALIDATION_ERROR"],
    ] as const) {
      const response = await app.request(url, {
        method: "PUT",
        headers: {
          ...localHost,
          origin: "http://127.0.0.1:3000",
          "X-PaperForge-Intent": "slide-authoring",
          "Content-Type": contentType,
        },
        body,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code } });
    }
    const reopened = await app.request(url, { headers: localHost });
    expect(await reopened.json()).toStrictEqual(JSON.parse(JSON.stringify(deck)));
  });

  it("downloads the latest saved edits, themes, lists, and notes as an editable PPTX", async () => {
    const { slides } = createServiceFixtures();
    const deck = slides.deck;
    const titleSlide = deck.sections[0]!.slides[0]!;
    const app = appWithDecks();
    const path = `/api/v1/slides/${deck.id}`;
    asTestOwner(persistence, () => persistence.repositories.slideDecks.save(deck));
    titleSlide.title = "Updated title & café";
    titleSlide.speakerNotes = "Updated note\nSecond line of notes";
    deck.title = "Updated café / deck";
    deck.theme = "deep-navy";
    const contentSlide = deck.sections
      .flatMap((section) => section.slides)
      .find((slide) => slide.layout === "titleAndContent")!;
    contentSlide.body.blocks.push({
      type: "orderedList",
      items: [
        {
          inlines: [
            { type: "text", text: "Editable first item ", marks: ["bold"] },
            { type: "text", text: "with italics", marks: ["italic"] },
          ],
        },
        { inlines: [{ type: "text", text: "Editable second item" }] },
      ],
    });
    const saved = await app.request(path, {
      method: "PUT",
      headers: jsonHeaders,
      body: JSON.stringify(deck),
    });
    expect(saved.status).toBe(200);

    const response = await app.request(`${path}/export.pptx`, { headers: localHost });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="PaperForge-Updated-cafe-deck.pptx"',
    );
    // The exporter stores XML without ZIP compression.
    const contents = Buffer.from(await response.arrayBuffer());
    expect(contents.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const xml = contents.toString("utf8");
    expect(xml).toContain("Updated title &amp; café");
    expect(xml).toContain("Updated note");
    expect(xml).toContain("Second line of notes");
    expect(xml).toContain('val="0B1832"');
    expect(xml).toContain('<a:buAutoNum type="arabicPeriod" startAt="1"');
    expect(xml).toContain("Editable first item");
    expect(xml).toContain("with italics");
    expect(xml).toContain("ppt/slides/slide4.xml");
    const numbered = [...xml.matchAll(/<a:p>[\s\S]*?<\/a:p>/g)].find(([paragraph]) =>
      paragraph.includes("Editable first item"),
    );
    expect(numbered?.[0].match(/<a:pPr\b/g)).toHaveLength(1);
  });

  it("returns structured errors for invalid, missing, and unexportable saved decks", async () => {
    const { slides } = createServiceFixtures();
    const deck = slides.deck;
    const app = appWithDecks();
    const validPath = `/api/v1/slides/${deck.id}/export.pptx`;
    const invalid = await app.request("/api/v1/slides/invalid/export.pptx", { headers: localHost });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    const missing = await app.request(validPath, { headers: localHost });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "NOT_FOUND" } });

    deck.sections[0]!.slides[0]!.title = "An invalid \u0000 character";
    asTestOwner(persistence, () => persistence.repositories.slideDecks.save(deck));
    const invalidText = await app.request(validPath, { headers: localHost });
    expect(invalidText.status).toBe(422);
    expect(await invalidText.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("downloads continuation pages with dense content, native numbers, and preserved notes", async () => {
    const { slides } = createServiceFixtures();
    const deck = slides.deck;
    const source = deck.sections
      .flatMap((section) => section.slides)
      .find((slide) => slide.layout === "twoColumn")!;
    source.leftColumn.content.blocks = [
      {
        type: "orderedList",
        items: Array.from({ length: 42 }, (_, index) => ({
          inlines: [
            {
              type: "text",
              text: `Entry ${index + 1}: Record one piece of evidence before moving on.`,
            },
          ],
        })),
      },
    ];
    source.rightColumn.content.blocks = [
      {
        type: "paragraph",
        inlines: [
          { type: "text", text: `Context ${"W".repeat(210)}\nLast sentence on the right.` },
        ],
      },
    ];
    source.speakerNotes = "Verify notes survive on the first export page.";
    const pages = slidePresentation.layout(source, deck.theme);
    expect(pages.length).toBeGreaterThan(1);
    expect(
      pages
        .flatMap(({ areas }) => areas)
        .every(({ lineHeight, paragraphs }) =>
          paragraphs.every(({ y, lines }) => y + lineHeight * lines.length <= 494.1),
        ),
    ).toBe(true);
    asTestOwner(persistence, () => persistence.repositories.slideDecks.save(deck));

    const response = await appWithDecks().request(`/api/v1/slides/${deck.id}/export.pptx`, {
      headers: localHost,
    });
    expect(response.status).toBe(200);
    const xml = Buffer.from(await response.arrayBuffer()).toString("utf8");
    expect(xml.match(/<p:sldId /g)).toHaveLength(
      deck.sections
        .flatMap(({ slides }) => slides)
        .reduce((count, slide) => count + slidePresentation.layout(slide, deck.theme).length, 0),
    );
    // Each page numbers on from the first item it shows.
    const continued = pages.at(-1)!.areas.flatMap(({ paragraphs }) => paragraphs);
    const start = continued.find(({ list }) => list)!.list!.start;
    expect(start).toBeGreaterThan(1);
    expect(xml).toContain(`type="arabicPeriod" startAt="${start}"`);
    expect(xml).toContain("Last sentence on the right.");
    expect(xml).toContain("Verify notes survive on the first export page.");
  });
});
