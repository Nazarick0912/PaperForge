import { afterEach, expect, it, vi } from "vitest";

import { deleteSlideDeck, listSlideDecks, updateSourceMetadata } from "./slides-library";

const deck = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Intro to PaperForge",
  courseCode: null,
  status: "draft",
  slideCount: 9,
  themeId: "academic-clean",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-02T00:00:00Z",
};
const patch = { courseCode: null, title: "Updated title", category: null };
const source = {
  id: "00000000-0000-4000-8000-000000000002",
  ...patch,
  draftStatus: "ready",
  createdAt: null,
  updatedAt: null,
};
const deleted = { deleted: true, id: deck.id };

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    path: `/api/v1/slides/${deck.id}`,
    method: "DELETE",
    call: () => deleteSlideDeck(deck.id),
    response: deleted,
    expected: deleted,
    intent: "slide-authoring",
  },
  {
    path: `/api/v1/sources/${source.id}`,
    method: "PATCH",
    call: () => updateSourceMetadata(source.id, patch),
    body: patch,
    response: { source },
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
  const olderDeck = {
    ...deck,
    id: "00000000-0000-4000-8000-000000000003",
    createdAt: null,
    updatedAt: null,
  };
  const decks = [deck, olderDeck];
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ decks }));
  vi.stubGlobal("fetch", fetcher);

  await expect(listSlideDecks()).resolves.toStrictEqual(decks);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "/api/v1/slides",
    expect.objectContaining({
      method: "GET",
      body: undefined,
      credentials: "same-origin",
      redirect: "error",
    }),
  );
  expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("X-PaperForge-Intent")).toBe(false);
});

it("rejects deletion confirmation for another deck", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ deleted: true, id: "00000000-0000-4000-8000-000000000004" }),
      ),
  );
  await expect(deleteSlideDeck(deck.id)).rejects.toMatchObject({ kind: "validation" });
});

it.each([undefined, 1])("rejects missing or malformed source metadata (%s)", async (courseCode) => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(Response.json({ source: { ...source, courseCode } })),
  );
  await expect(updateSourceMetadata(source.id, patch)).rejects.toMatchObject({
    kind: "validation",
  });
});
