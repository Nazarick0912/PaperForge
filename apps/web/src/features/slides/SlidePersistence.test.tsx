import { SlideDeckSchema, type SlideDeck } from "@paperforge/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sampleDeck } from "./sample-deck";
import { SlidesPage } from "./SlidesPage";

function CurrentUrl() {
  const { pathname, search } = useLocation();
  return (
    <span data-testid="current-url">
      {pathname}
      {search}
    </span>
  );
}

function renderSlides(url = "/slides?mode=sample") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SlidesPage />
      <CurrentUrl />
    </MemoryRouter>,
  );
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function editTitle(title: string) {
  click("Edit slide");
  fireEvent.change(screen.getByRole("textbox", { name: "Slide title" }), {
    target: { value: title },
  });
  click("Save slide");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Saving and reopening decks", () => {
  it("saves the edited deck, updates the URL, and opens the same deck on a fresh page", async () => {
    let saved: SlideDeck | undefined;
    const fetcher = vi.fn<typeof fetch>(async (_url, options) => {
      if (options?.method === "PUT")
        saved = SlideDeckSchema.parse(JSON.parse(String(options.body)));
      return Response.json(saved);
    });
    vi.stubGlobal("fetch", fetcher);
    const page = renderSlides();
    editTitle("SQLite can reopen this edit");
    click("Slide design");
    fireEvent.click(screen.getByRole("radio", { name: "Warm Editorial" }));
    fireEvent.click(screen.getByRole("radio", { name: "Large" }));
    click("Save deck");
    await screen.findByText("Deck saved. Reopen it from this URL.");
    if (!saved) throw new Error("Expected the request to save a deck");
    expect(saved.theme).toBe("warm-editorial");
    const url = `/slides?deck=${saved.id}`;
    await waitFor(() => expect(screen.getByTestId("current-url")).toHaveTextContent(url));
    await screen.findByRole("article", { name: "SQLite can reopen this edit" });
    expect(fetcher).toHaveBeenCalledWith(
      `/api/v1/slides/${saved.id}`,
      expect.objectContaining({ method: "PUT", redirect: "error" }),
    );

    click("View sample deck");
    expect(
      await screen.findByRole("article", { name: "Reading Data with Confidence" }),
    ).toBeVisible();

    page.unmount();
    fetcher.mockClear();
    renderSlides(url);
    expect(
      await screen.findByRole("article", { name: "SQLite can reopen this edit" }),
    ).toBeVisible();
    click("Slide design");
    expect(screen.getByRole("radio", { name: "Warm Editorial" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Standard" })).toBeChecked();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      `/api/v1/slides/${saved.id}`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("keeps unsaved edits and the same page when a save fails", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Offline")));
    renderSlides();
    editTitle("Keep these local changes");
    click("Save deck");
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByRole("article", { name: "Keep these local changes" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Save deck" })).toBeEnabled();
    expect(screen.getByTestId("current-url")).toHaveTextContent(/^\/slides\?mode=sample$/);
  });

  it("shows the recovery message and keeps edits after a stale-source conflict", async () => {
    const message =
      "A source document referenced by this deck is no longer available. Regenerate the draft using sources from the Source library.";
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json({ error: { code: "HTTP_ERROR", message } }, { status: 409 }),
        ),
    );
    renderSlides();
    editTitle("Keep this draft");
    click("Save deck");
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("article", { name: "Keep this draft" })).toBeVisible();
    expect(screen.getByTestId("current-url")).toHaveTextContent(/^\/slides\?mode=sample$/);
  });

  it("offers a return to the sample for an invalid saved-deck link", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    renderSlides("/slides?deck=invalid");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This saved deck link has an invalid ID.",
    );
    expect(fetcher).not.toHaveBeenCalled();
    click("View sample deck");
    expect(screen.getByRole("article", { name: "Reading Data with Confidence" })).toBeVisible();
  });

  it("downloads the saved PPTX after edits have been saved", async () => {
    const contentType = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    const deckPath = `/api/v1/slides/${sampleDeck.id}`;
    const filename = "PaperForge-My-Deck.pptx";
    let saved = sampleDeck;
    const fetcher = vi.fn<typeof fetch>(async (url, options) => {
      if (options?.method === "PUT")
        saved = SlideDeckSchema.parse(JSON.parse(String(options.body)));
      if (url === `${deckPath}/export.pptx`) {
        return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          headers: {
            "Content-Type": contentType,
            "Content-Disposition": `attachment; filename="${filename}"`,
          },
        });
      }
      return Response.json(saved);
    });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = vi.fn(() => "blob:paperforge-test");
        static override revokeObjectURL = vi.fn();
      },
    );
    const downloadClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toBe(filename);
        expect(this.href).toBe("blob:paperforge-test");
      });

    renderSlides(`/slides?deck=${sampleDeck.id}`);
    await screen.findByRole("button", { name: "Download PPTX" });
    editTitle("A saved edit that will be exported");
    expect(screen.getByRole("button", { name: "Download PPTX" })).toBeDisabled();
    expect(screen.getByText("Save your changes before downloading the PPTX.")).toBeVisible();
    click("Save deck");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Download PPTX" })).toBeEnabled(),
    );
    click("Download PPTX");

    await waitFor(() => expect(downloadClick).toHaveBeenCalledOnce());
    expect(fetcher).toHaveBeenCalledWith(
      `${deckPath}/export.pptx`,
      expect.objectContaining({
        method: "GET",
        redirect: "error",
      }),
    );
    expect(saved.sections[0]?.slides[0]?.title).toBe("A saved edit that will be exported");
  });
});
