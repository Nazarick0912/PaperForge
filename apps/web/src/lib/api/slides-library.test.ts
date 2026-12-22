import { afterEach, expect, it, vi } from "vitest";

import { deleteSlideDeck, listSlideDecks, updateSourceMetadata } from "./slides-library";

const deck = {
  id: "deck #1",
  title: "Intro to PaperForge",
  courseCode: null,
  status: "draft",
  slideCount: 9,
  themeId: "academic-clean",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-02T00:00:00Z",
};
const patch = { courseCode: null, title: "Updated title", category: null };
const source = { id: "source +1", ...patch };
const deleted = { deleted: true, id: deck.id };

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    path: "/api/v1/slides",
    method: "GET",
    call: () => listSlideDecks(),
    response: { decks: [deck] },
    expected: [deck],
    intent: null,
  },
  {
    path: "/api/v1/slides/deck%20%231",
    method: "DELETE",
    call: () => deleteSlideDeck(deck.id),
    response: deleted,
    expected: deleted,
    intent: "slide-authoring",
  },
  {
    path: "/api/v1/sources/source%20%2B1",
    method: "PATCH",
    call: () => updateSourceMetadata(source.id, patch),
    body: patch,
    response: { source: { ...source, content: [] } },
    expected: source,
    intent: "ingestion",
  },
])("uses $method $path and parses the response", async (entry) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(entry.response));
  vi.stubGlobal("fetch", fetcher);

  await expect(entry.call()).resolves.toStrictEqual(entry.expected);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    entry.path,
    expect.objectContaining({
      method: entry.method,
      body: JSON.stringify(entry.body),
      credentials: "same-origin",
      redirect: "error",
    }),
  );
  expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("X-PaperForge-Intent")).toBe(
    entry.intent,
  );
});

it("returns all decks when an older deck has null timestamps", async () => {
  const olderDeck = { ...deck, id: "older-deck", createdAt: null, updatedAt: null };
  const decks = [deck, olderDeck];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ decks })));

  await expect(listSlideDecks()).resolves.toStrictEqual(decks);
});

it("rejects deletion confirmation for another deck", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(Response.json({ deleted: true, id: "another-deck" })),
  );
  await expect(deleteSlideDeck(deck.id)).rejects.toMatchObject({ kind: "validation" });
});
