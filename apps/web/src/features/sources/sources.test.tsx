import {
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceDocumentSchema,
  type SourceDocument,
  type SourceVisualAsset,
  type SourceList,
} from "@paperforge/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setWorkspaceUser } from "../../lib/workspace";
import { SourcesPage } from "./index";
import { makeRichHybridSource } from "./evidence.fixture";

const sourceId = crypto.randomUUID();
const jobId = crypto.randomUUID();
const nextJob = crypto.randomUUID();
const lastJob = crypto.randomUUID();
const cursor = crypto.randomUUID();
const time = "2026-12-01T00:00:00Z";
const course = {
  id: crypto.randomUUID(),
  code: "CAT 304",
  title: "Assessment",
  description: "",
  createdAt: time,
  updatedAt: time,
};
const source = {
  id: sourceId,
  title: "Teaching notes",
  fileName: "lecture.pdf",
  format: "pdf",
  status: "partial",
  segmentCount: 12,
  warningCount: 1,
  retainedVisualCount: 0,
  unresolvedVisualCount: 0,
  courseCode: course.code,
} satisfies SourceList["sources"][number];
const document: SourceDocument = {
  id: sourceId,
  fileName: "lecture.pdf",
  format: "pdf",
  status: "partial",
  segments: Array.from({ length: 12 }, (_, i) => ({
    id: crypto.randomUUID(),
    text: "Excerpt " + (i + 1),
    locator: { kind: "pdf-page", pageNumber: i + 1 },
  })),
  warnings: [
    {
      code: "UNREADABLE_CONTENT",
      locator: { kind: "pdf-page", pageNumber: 2 },
      message: "Page 2: The figure could not be read.",
    },
  ],
};
let items: SourceList["sources"];
const fetcher = vi.fn<typeof fetch>();
let upload: (url: string, init?: RequestInit) => Response;
let job: (id: string, method?: string) => Response;
let patch: (init?: RequestInit) => Response;
let removal: () => Response;
let retrieved: SourceDocument;

beforeEach(() => {
  setWorkspaceUser(crypto.randomUUID());
  retrieved = document;
  items = [
    source,
    {
      ...source,
      id: crypto.randomUUID(),
      title: "Seminar slides",
      fileName: "seminar.pptx",
      format: "pptx",
      courseCode: null,
    },
  ];
  const useUnexpected = () => {
    throw new Error("Unexpected request");
  };
  upload = job = patch = removal = useUnexpected;
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/v1/sources/upload")) return upload(url, init);
      if (url.startsWith("/api/v1/ingestion-jobs/"))
        return job(url.split("/").at(-1)!, init?.method);
      if (url === "/api/v1/sources/" + sourceId) {
        if (init?.method === "PATCH") return patch(init);
        if (init?.method === "DELETE") {
          expect(new Headers(init.headers).get(INGESTION_INTENT_HEADER)).toBe("ingestion");
          expect(init.redirect).toBe("error");
          return removal();
        }
        return Response.json({ source: retrieved });
      }
      if (url.startsWith("/api/v1/sources/" + sourceId + "/assets/")) {
        const asset = retrieved.ingestion?.visualAssets.find(({ id }) => url.endsWith("/" + id));
        if (!asset) throw new Error("Unexpected visual asset");
        return new Response(new Uint8Array(asset.byteLength), {
          headers: { "Content-Type": asset.mimeType },
        });
      }
      if (url === "/api/v1/sources/ingestion-capabilities")
        return Response.json({ defaultMode: "native-only", hybridAvailable: true });
      if (url === "/api/v1/courses") return Response.json({ courses: [course] });
      if (url === "/api/v1/assessments") return Response.json([]);
      if (url === "/api/v1/slides") return Response.json({ decks: [] });
      if (url === "/api/v1/sources")
        return Response.json({ sources: items.slice(0, 1), nextCursor: cursor });
      if (url === "/api/v1/sources?cursor=" + cursor)
        return Response.json({ sources: items.slice(1) });
      throw new Error("Unexpected request");
    }),
  );
});
afterEach(() => {
  setWorkspaceUser(null);
  vi.unstubAllGlobals();
});

function open(path = "/sources") {
  render(
    <MemoryRouter initialEntries={[path]}>
      <SourcesPage />
    </MemoryRouter>,
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
function edit(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
function choose(...names: string[]) {
  fireEvent.change(screen.getByLabelText("Documents"), {
    target: { files: names.map((name) => new File(["fixture"], name)) },
  });
}

it("loads all pages, filters the library, and respects deep links to extracted content", async () => {
  open("/sources?open=" + sourceId + "&page=11");
  expect(await screen.findByRole("dialog", { name: "Teaching notes" })).toBeVisible();
  expect(await screen.findByText("Excerpt 11")).toBeVisible();
  expect(screen.queryByText("Excerpt 1")).toBeNull();
  fireEvent.click(screen.getByText("Reading warnings (1)"));
  expect(await screen.findByText("The figure could not be read.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Create exam" })).toHaveAttribute(
    "href",
    "/exams/new?source=" + sourceId,
  );
  expect(screen.getByRole("link", { name: "Create quiz" })).toHaveAttribute(
    "href",
    "/quizzes/new?source=" + sourceId,
  );
  expect(screen.getByRole("link", { name: "Create slides" })).toHaveAttribute(
    "href",
    "/slides/new?source=" + sourceId,
  );
  click("Previous excerpts");
  expect(screen.getByText("Excerpt 1")).toBeVisible();
  click("Close");
  expect(screen.getByText("Seminar slides")).toBeVisible();
  edit("Format", "pptx");
  expect(screen.queryByText("Teaching notes")).toBeNull();
  edit("Format", "");
  edit("Course", "code:" + course.code);
  expect(screen.queryByText("Seminar slides")).toBeNull();
  edit("Search sources", "missing");
  expect(screen.getByText("No matching sources")).toBeVisible();
  click("Clear filters");
  expect(screen.getByText("Seminar slides")).toBeVisible();
});

it.each(["pdf", "docx"] as const)(
  "keeps %s source edits on failure and shows the server refusal after confirmed deletion",
  async (format) => {
    if (format === "docx") {
      const fileName = "lecture.docx";
      items[0] = { ...source, format, fileName };
      retrieved = {
        ...document,
        format,
        fileName,
        segments: document.segments.map(({ id, text }, index) => ({
          id,
          text,
          locator: { kind: "docx-paragraph", paragraphNumber: index + 1 },
        })),
        warnings: [{ code: "UNREADABLE_CONTENT", message: "One figure could not be read." }],
      };
    }
    const unavailable = (message: string) =>
      Response.json({ error: { code: "HTTP_ERROR", message } }, { status: 409 });
    const save = vi.fn((init?: RequestInit) => {
      const metadata = JSON.parse(String(init?.body));
      expect(metadata).toEqual({ title: "Revised notes", courseCode: null });
      return Response.json({
        source: {
          id: sourceId,
          title: metadata.title,
          courseCode: metadata.courseCode,
          draftStatus: "draft",
          category: null,
          createdAt: time,
          updatedAt: time,
        },
      });
    });
    patch = () => unavailable("The source is busy.");
    removal = () => unavailable("The quiz Midterm still uses this source.");
    open("/sources?open=" + sourceId);
    await screen.findByText("Excerpt 1");
    click("Edit title and course");
    edit("Title", "Revised notes");
    fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Course"), {
      target: { value: "" },
    });
    click("Save changes");
    expect(await screen.findByRole("alert")).toHaveTextContent("The source is busy.");
    expect(screen.getByLabelText("Title")).toHaveValue("Revised notes");
    patch = save;
    click("Save changes");
    expect(await screen.findByRole("dialog", { name: "Revised notes" })).toBeVisible();
    click("Delete source");
    expect(screen.getByText("Delete this source?")).toBeVisible();
    click("Cancel");
    expect(screen.queryByText("Delete this source?")).toBeNull();
    click("Delete source");
    click("Confirm deletion");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The quiz Midterm still uses this source.",
    );
    removal = () => {
      items = items.filter((item) => item.id !== sourceId);
      return new Response(null, { status: 204 });
    };
    click("Confirm deletion");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Revised notes")).toBeNull();
  },
);

it("uploads one file at a time and sends hybrid consent only after the lecturer opts in", async () => {
  const order: string[] = [];
  upload = (url, init) => {
    const headers = new Headers(init?.headers);
    const part = (init?.body as FormData).get("file") as File;
    expect(url).toBe("/api/v1/sources/upload?courseCode=CAT+304");
    expect(headers.get(INGESTION_INTENT_HEADER)).toBe("ingestion");
    expect(headers.get(INGESTION_EXTRACTION_MODE_HEADER)).toBe(
      part.name === "broken.docx" ? null : "hybrid",
    );
    expect(headers.get(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)).toBe(
      part.name === "broken.docx" ? null : INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    );
    order.push(part.name);
    return Response.json(
      {
        status: "queued",
        jobId: part.name === "broken.docx" ? jobId : part.name === "scan.pdf" ? nextJob : lastJob,
      },
      { status: 202 },
    );
  };
  let completed = false;
  job = (id) => {
    order.push(id);
    if (id === jobId)
      return Response.json({
        jobId,
        status: "failed",
        failure: { code: "INVALID_DOCUMENT", message: "This Office file is damaged." },
      });
    if (id === lastJob)
      return Response.json({ jobId: lastJob, status: "completed", sourceId: cursor });
    if (!completed) {
      completed = true;
      return Response.json({
        jobId: nextJob,
        status: "extracting-visuals",
        visualProgress: { completed: 1, total: 3 },
      });
    }
    return Response.json({ jobId: nextJob, status: "completed", sourceId });
  };
  patch = (init) => {
    expect(JSON.parse(String(init?.body))).toEqual({ title: "Scanned lecture" });
    return Response.json({
      source: {
        id: sourceId,
        title: "Scanned lecture",
        courseCode: course.code,
        draftStatus: "draft",
        category: null,
        createdAt: time,
        updatedAt: time,
      },
    });
  };
  open("/sources?upload=1");
  const dialog = screen.getByRole("dialog", { name: "Upload documents" });
  const consent = within(dialog).getByRole.bind(within(dialog), "checkbox", {
    name: /I agree to send page/,
  });
  await within(dialog).findByRole("checkbox");
  expect(consent()).not.toBeChecked();
  choose("broken.docx");
  fireEvent.change(within(dialog).getByLabelText("Course"), { target: { value: course.code } });
  click("Upload");
  expect(await within(dialog).findByText("This Office file is damaged.")).toBeVisible();
  await waitFor(() => expect(within(dialog).getByLabelText("Documents")).toBeEnabled());
  choose("scan.pdf", "unrecognized.txt", "after.pptx");
  expect(await within(dialog).findByText("Choose a PDF, DOCX or PPTX file.")).toBeVisible();
  fireEvent.click(consent());
  const [title] = within(dialog).getAllByLabelText("Title (optional)");
  fireEvent.change(title!, { target: { value: "Scanned lecture" } });
  click("Upload remaining");
  expect(await within(dialog).findByText("Reading page images (1 of 3)")).toBeVisible();
  expect(order).toEqual(["broken.docx", jobId, "scan.pdf", nextJob]);
  await waitFor(() => expect(within(dialog).getAllByText("Added to library")).toHaveLength(2));
  expect(order).toEqual([
    "broken.docx",
    jobId,
    "scan.pdf",
    nextJob,
    nextJob,
    "after.pptx",
    lastJob,
  ]);
  expect(
    fetcher.mock.calls.some(
      ([url, init]) => url === "/api/v1/sources/" + sourceId && init?.method === "PATCH",
    ),
  ).toBe(true);
});

it("cancels the admitted job without starting the next file", async () => {
  const uploads = vi.fn(() => Response.json({ jobId, status: "queued" }, { status: 202 }));
  upload = uploads;
  job = (id, method) =>
    Response.json({ jobId: id, status: method === "DELETE" ? "cancelled" : "extracting" });
  open("/sources?upload=1");
  choose("reading.pptx", "next.docx");
  click("Upload");
  await screen.findByText("Reading document");
  click("Cancel uploads");
  expect(await screen.findByText("Cancelled")).toBeVisible();
  expect(uploads).toHaveBeenCalledOnce();
  expect(
    fetcher.mock.calls.some(
      ([url, init]) => url === "/api/v1/ingestion-jobs/" + jobId && init?.method === "DELETE",
    ),
  ).toBe(true);
});

it("renders structured evidence from a saved source and retrieves a visual by its asset ID", async () => {
  retrieved = makeRichHybridSource(sourceId);
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:visual-check";
      }
      static override revokeObjectURL = revoke;
    },
  );
  open("/sources?open=" + sourceId);
  const table = await screen.findByRole("table");
  expect(within(table).getByRole("columnheader", { name: "Reading" })).toBeVisible();
  expect(within(table).getByText("20.0")).toBeVisible();
  expect(within(table).getByLabelText("Empty cell")).toBeVisible();
  expect(within(table).getByText("Unreadable")).toBeVisible();
  expect(screen.getByText("Approximate expression")).toBeVisible();
  expect(screen.getByRole("math", { name: "E = mc²" })).toBeVisible();
  expect(screen.getByText("Enrollment Trend")).toBeVisible();
  expect(screen.queryByText("test-image-service")).toBeNull();
  fireEvent.click(screen.getByText("Visuals"));
  expect(await screen.findByRole("img", { name: "Table 1. Readings" })).toHaveAttribute(
    "src",
    "blob:visual-check",
  );
  expect(screen.getByText("One table cell remained blurry after visual extraction.")).toBeVisible();
  click("Close");
  expect(revoke).toHaveBeenCalledWith("blob:visual-check");
});

it("previews an Office JPEG and its derived PNG and releases both object URLs", async () => {
  const originalId = crypto.randomUUID();
  const derivedId = crypto.randomUUID();
  const segmentId = crypto.randomUUID();
  const provenance = {
    kind: "pptx",
    section: "slide",
    granularity: "structural-element",
    slideNumber: 3,
    shapeName: "Circuit diagram",
    shapeId: "6",
    sourcePart: "ppt/slides/slide7.xml",
    relationshipId: "rId5",
  } as const;
  const original: SourceVisualAsset = {
    id: originalId,
    kind: "embedded-original",
    provenance,
    mimeType: "image/jpeg",
    byteLength: 4,
    sha256: "a".repeat(64),
  };
  const derived: SourceVisualAsset = {
    ...original,
    id: derivedId,
    mimeType: "image/png",
    kind: "derived-image",
    derivedFrom: { assetId: originalId, transformation: "Decode JPEG and encode PNG" },
  };
  retrieved = SourceDocumentSchema.parse({
    id: sourceId,
    fileName: "slides.pptx",
    status: "ready",
    format: "pptx",
    segments: [{ id: segmentId, text: "Circuit lesson" }],
    warnings: [],
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: [{ segmentId: segmentId, kind: "text", origin: "native", provenance }],
      visualAssets: [original, derived],
      auxiliaryContent: [],
      unresolvedVisuals: [],
    },
  });
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL(blob: Blob) {
        return "blob:" + blob.type;
      }
      static override revokeObjectURL = revoke;
    },
  );
  open("/sources?open=" + sourceId);
  fireEvent.click(await screen.findByText("Visuals"));
  const image = () => screen.findByRole("img", { name: "Extracted document image" });
  expect(await image()).toHaveAttribute("src", "blob:image/jpeg");
  expect(screen.getByText("Slide 3", { selector: "figcaption strong" })).toBeVisible();
  click("Next visual");
  expect(await image()).toHaveAttribute("src", "blob:image/png");
  expect(revoke).toHaveBeenCalledWith("blob:image/jpeg");
  click("Close");
  expect(revoke).toHaveBeenCalledWith("blob:image/png");
});

it("retries the title update without uploading the already saved file again", async () => {
  const uploads = vi.fn(() => Response.json({ jobId, status: "queued" }, { status: 202 }));
  upload = uploads;
  job = () => Response.json({ jobId, status: "completed", sourceId });
  patch = () =>
    Response.json(
      { error: { code: "HTTP_ERROR", message: "The title could not be saved." } },
      { status: 409 },
    );
  open("/sources?upload=1");
  choose("reading.pptx");
  edit("Title (optional)", "Teaching handout");
  click("Upload");
  expect(await screen.findByText("The title could not be saved.")).toBeVisible();
  expect(screen.getByLabelText("Title (optional)")).toHaveValue("Teaching handout");
  patch = (init) => {
    expect(JSON.parse(String(init?.body))).toEqual({ title: "Teaching handout" });
    return Response.json({
      source: {
        id: sourceId,
        title: "Teaching handout",
        category: null,
        draftStatus: "draft",
        courseCode: null,
        createdAt: time,
        updatedAt: time,
      },
    });
  };
  click("Save title");
  expect(await screen.findByText("Added to library")).toBeVisible();
  expect(uploads).toHaveBeenCalledOnce();
});
