import { AppRouter } from "../../app/router";
import { UploadProvider, useUpload, useUploadedSources } from "../../components/studio/Upload";
import {
  INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER,
  INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
  INGESTION_EXTRACTION_MODE_HEADER,
  INGESTION_INTENT_HEADER,
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceAssignmentSchema,
  SourceDocumentSchema,
  projectSourceSegmentText,
  type Course,
  type SourceDocument,
  type SourceMetadataUpdate,
  type SourceVisualAsset,
  type SourceList,
  type SourceOverview,
  type SourceReadiness,
  type SourceRetrieval,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { Drawer, Steps } from "../../components/studio";
import { reload, setWorkspaceUser } from "../../lib/workspace";
import { EducatorEvidence } from "./EducatorEvidence";
import { SourcesPage } from "./index";
import { makeRichHybridSource } from "./evidence.fixture";

const sourceId = crypto.randomUUID();
const jobId = crypto.randomUUID();
const nextJob = crypto.randomUUID();
const lastJob = crypto.randomUUID();
const lastSource = crypto.randomUUID();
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
const needsCheck: SourceReadiness = {
  state: "needs-check",
  reasons: [
    {
      code: "unread",
      severity: "gap",
      message: "Some pages could not be read.",
      location: { unit: "page", numbers: [2, 3, 5, 7, 9, 10, 11, 13, 14, 16] },
    },
    {
      code: "visual",
      severity: "gap",
      message: "An image could not be read.",
      location: { unit: "page", numbers: [3] },
    },
    { code: "partial", severity: "note", message: "Some small details may be uncertain." },
  ],
};
const ready: SourceReadiness = {
  state: "ready",
  reasons: [
    { code: "disabled", severity: "note", message: "Images were skipped in text-only mode." },
  ],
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
  readiness: needsCheck,
  contentSummary: { unit: "page", count: 16 },
} satisfies SourceList["sources"][number];
const document: SourceDocument = {
  id: sourceId,
  fileName: "lecture.pdf",
  format: "pdf",
  status: "partial",
  segments: Array.from({ length: 12 }, (_, i) => ({
    id: crypto.randomUUID(),
    text: "Part " + (i + 1),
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
let courses: Course[];
let capabilities: () => Response;
let addCourse: (init?: RequestInit) => Response;
let items: SourceList["sources"];
const fetcher = vi.fn<typeof fetch>();
let upload: (url: string, init?: RequestInit) => Response | Promise<Response>;
let job: (id: string, method?: string) => Response;
let assign: (ids: string[], courseCode: string | null) => Promise<Response>;
let patch: (init?: RequestInit, id?: string) => Response;
let removal: (init?: RequestInit) => Response;
let retrieved: SourceDocument;
let detailFields: Omit<SourceRetrieval, "source">;
let account: string | null;
function session() {
  return account
    ? Response.json({
        user: {
          id: account,
          displayName: "Dr Tan",
          email: "tan@example.test",
          role: "educator",
          disabled: false,
          createdAt: time,
          updatedAt: time,
        },
      })
    : new Response(null, { status: 401 });
}

beforeEach(() => {
  account = crypto.randomUUID();
  setWorkspaceUser(account);
  retrieved = document;
  detailFields = { readiness: needsCheck, contentSummary: source.contentSummary };
  items = [
    source,
    {
      ...source,
      id: crypto.randomUUID(),
      title: "Seminar slides",
      fileName: "seminar.pptx",
      format: "pptx",
      courseCode: null,
      readiness: ready,
      contentSummary: { unit: "slide", count: 1 },
    },
  ];
  const useUnexpected = () => {
    throw new Error("Unexpected request");
  };
  upload = job = removal = useUnexpected;
  patch = (init, id = sourceId) => saveMetadata(id, init);
  assign = async (ids, courseCode) => {
    const sources = await Promise.all(
      ids.map(async (id) => {
        const response = saveMetadata(id, { body: JSON.stringify({ courseCode }) });
        return (await response.json()).source;
      }),
    );
    return Response.json({ sources });
  };
  courses = [course];
  capabilities = () => Response.json({ defaultMode: "native-only", hybridAvailable: true });
  addCourse = (init) => {
    const created = { ...course, id: crypto.randomUUID(), ...JSON.parse(String(init?.body)) };
    courses.push(created);
    return Response.json({ course: created }, { status: 201 });
  };
  vi.stubGlobal(
    "fetch",
    fetcher.mockReset().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") return session();
      if (url.startsWith("/api/v1/sources/upload")) return upload(url, init);
      if (url.startsWith("/api/v1/ingestion-jobs/"))
        return job(url.split("/").at(-1)!, init?.method);
      if (url === "/api/v1/sources" && init?.method === "PATCH") {
        expect(new Headers(init.headers).get(INGESTION_INTENT_HEADER)).toBe("ingestion");
        const { ids, courseCode } = SourceAssignmentSchema.parse(JSON.parse(String(init.body)));
        return assign(ids, courseCode);
      }
      if (url.startsWith("/api/v1/sources/") && init?.method === "PATCH")
        return patch(init, url.split("/").at(-1));
      if (url === "/api/v1/sources/" + sourceId) {
        if (init?.method === "DELETE") {
          expect(new Headers(init.headers).get(INGESTION_INTENT_HEADER)).toBe("ingestion");
          expect(init.redirect).toBe("error");
          return removal(init);
        }
        return Response.json({ source: retrieved, ...detailFields });
      }
      if (url === "/api/v1/sources/" + lastSource)
        return Response.json({
          source: { ...document, id: lastSource, status: "ready", warnings: [] },
          readiness: ready,
          contentSummary: { unit: "slide", count: 1 },
        });
      if (url.startsWith("/api/v1/sources/" + sourceId + "/assets/")) {
        const asset = retrieved.ingestion?.visualAssets.find(({ id }) => url.endsWith("/" + id));
        if (!asset) throw new Error("Unexpected visual asset");
        return new Response(new Uint8Array(asset.byteLength), {
          headers: { "Content-Type": asset.mimeType },
        });
      }
      if (url === "/api/v1/sources/ingestion-capabilities") return capabilities();
      if (url === "/api/v1/courses")
        return init?.method === "POST" ? addCourse(init) : Response.json({ courses });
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
  localStorage.clear();
  vi.unstubAllGlobals();
});

function open(path = "/sources") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <UploadProvider>
        <SourcesPage />
      </UploadProvider>
    </MemoryRouter>,
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
function edit(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
function saveMetadata(id: string, init?: RequestInit) {
  const { status, ...changes } = JSON.parse(String(init?.body)) as SourceMetadataUpdate;
  const existing = items.find((item) => item.id === id);
  const saved = {
    id,
    title: existing?.title ?? null,
    courseCode: existing?.courseCode ?? null,
    category: null,
    draftStatus: status ?? "draft",
    createdAt: time,
    updatedAt: time,
    ...changes,
  };
  items = items.map((item) => (item.id === id ? { ...item, ...saved } : item));
  return Response.json({ source: saved });
}

async function choose(...names: string[]) {
  fireEvent.change(screen.getByLabelText("Documents"), {
    target: { files: names.map((name) => new File(["fixture"], name, { lastModified: 1 })) },
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^(Upload|Retry uploads)$/ })).toBeEnabled(),
  );
}

it("uses one picker for keyboard and drops files into the existing queue without duplicates", async () => {
  courses = [];
  items = [];
  open("/sources?upload=1");
  const drop = screen.getByRole("button", { name: /Drop files here or choose/ });
  expect(drop).toHaveAccessibleDescription("PDF, Word or PowerPoint, up to 25 MB each");
  expect(screen.queryByLabelText("Add to course")).toBeNull();
  expect(screen.queryByRole("button", { name: "New course" })).toBeNull();
  const picker = vi.spyOn(screen.getByLabelText("Documents"), "click");
  fireEvent.click(drop);
  expect(picker).toHaveBeenCalledOnce();
  await choose("Week_01  notes.PDF");
  const more = screen.getByRole("button", { name: "Add more files" });
  const dataTransfer = {
    files: [
      new File(["fixture"], "Week_01  notes.PDF", { lastModified: 1 }),
      new File([], "empty.docx"),
      new File(["fixture"], "lecture.pptx"),
    ],
  };
  fireEvent.dragOver(more, { dataTransfer });
  expect(more).toHaveClass("border-ed-accent");
  fireEvent.drop(more, { dataTransfer });
  const queue = within(screen.getByRole("list", { name: "Upload queue" }));
  expect(queue.getAllByRole("listitem")).toHaveLength(3);
  expect(queue.getByText("Week 01 notes")).toBeVisible();
  expect(queue.getByText("This file is empty.")).toBeVisible();
  expect(queue.getAllByText("7 bytes")).toHaveLength(2);
  expect(queue.queryByLabelText("File title")).toBeNull();
  expect(queue.queryByRole("button", { name: /Rename/ })).toBeNull();
  expect(queue.getAllByText("Waiting")).toHaveLength(2);
  click("Remove lecture");
  expect(queue.queryByText("lecture")).toBeNull();
});

it.each(["unavailable", "failed"])("uploads text only when visual reading is %s", async (state) => {
  capabilities = () =>
    state === "failed"
      ? new Response(null, { status: 503 })
      : Response.json({ defaultMode: "native-only", hybridAvailable: false });
  upload = (_, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.has(INGESTION_EXTRACTION_MODE_HEADER)).toBe(false);
    expect(headers.has(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)).toBe(false);
    return Response.json({ jobId, status: "queued" }, { status: 202 });
  };
  job = () => Response.json({ jobId, status: "completed", sourceId });
  open("/sources?upload=1");
  await choose("Week_2__notes.docx");
  expect(screen.queryByRole("checkbox", { name: "Read figures and scanned pages" })).toBeNull();
  if (state === "failed") expect(screen.getByText(/Uploads will use text only/)).toBeVisible();
  else expect(screen.queryByText(/Uploads will use text only/)).toBeNull();
  click("Upload");
  expect(await screen.findByText("1 document added. 1 needs a check.")).toBeVisible();
  click("Close");
  expect(await screen.findByRole("heading", { name: "Source Library" })).toBeVisible();
});

it("creates and selects a new course from the upload dialog with a friendly duplicate-code error", async () => {
  const original = addCourse;
  addCourse = (init) =>
    JSON.parse(String(init?.body)).code === course.code
      ? Response.json({ error: { code: "HTTP_ERROR", message: "Duplicate" } }, { status: 409 })
      : original(init);
  const sent = successfulUpload();
  const originalUpload = upload;
  upload = (url, init) => {
    expect(url).toBe("/api/v1/sources/upload?courseCode=BIO101");
    expect(new Headers(init?.headers).get(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER)).toBe(
      INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE,
    );
    return originalUpload(url, init);
  };
  open("/sources?upload=1");
  fireEvent.click(await screen.findByRole("button", { name: "New course" }));
  expect(screen.getByLabelText("Course code")).toHaveAttribute("placeholder", "e.g. BIO101");
  edit("Course code", course.code);
  edit("Course title", "Introduction to biology");
  click("Save course");
  expect(
    await screen.findByText("A course already uses this code. Enter a different code."),
  ).toBeVisible();
  expect(screen.getByLabelText("Course code")).toHaveAttribute("aria-invalid", "true");
  edit("Course code", "BIO101");
  click("Save course");
  await waitFor(() => expect(screen.getByLabelText("Add to course")).toHaveValue("BIO101"));
  await choose("week_1.pdf");
  click("Upload");
  expect(await screen.findByText("1 document added. 1 needs a check.")).toBeVisible();
  expect(sent).toEqual(["A:week_1.pdf"]);
});

it("creates a first course once and retries only sources that could not be assigned", async () => {
  courses = [];
  items[0] = { ...source, courseCode: null };
  const creation = vi.fn(addCourse);
  addCourse = creation;
  const second = items[1]!.id;
  const assignSaved = assign;
  const assignment = vi.fn(assign).mockImplementationOnce((ids, code) =>
    assignSaved(
      ids.filter((id) => id !== second),
      code,
    ),
  );
  assign = assignment;
  open();
  expect(
    await screen.findByRole("heading", { name: "Organise your library by course" }),
  ).toBeVisible();
  click("Create a course");
  expect(screen.getByText("Organise your library by course")).toBeVisible();
  const form = within(screen.getByRole("dialog", { name: "Create a course" }));
  expect(form.getByRole("checkbox", { name: "Teaching notes" })).toBeChecked();
  expect(form.getByRole("checkbox", { name: "Seminar slides" })).toBeChecked();
  edit("Course code", "BIO101");
  edit("Course title", "Introduction to biology");
  click("Create course");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "BIO101 was created. 1 assigned, 1 could not be assigned.",
  );
  expect(form.getByText("Could not assign this source.")).toBeVisible();
  click("Retry assignment");
  const notice = await screen.findByText("2 sources added to BIO101.");
  await waitFor(() => expect(notice).toHaveFocus());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(creation).toHaveBeenCalledOnce();
  expect(assignment.mock.calls).toEqual([
    [[sourceId, second], "BIO101"],
    [[second], "BIO101"],
  ]);
  expect(items.every((item) => item.courseCode === "BIO101")).toBe(true);
});

it("restores row focus on cancel and focuses a duplicate code in the dialog", async () => {
  courses = [];
  items[0] = { ...source, courseCode: null };
  addCourse = () =>
    Response.json({ error: { code: "HTTP_ERROR", message: "Duplicate" } }, { status: 409 });
  open();
  const trigger = await screen.findByRole("button", { name: /Course for Seminar slides/ });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = within(screen.getByRole("dialog", { name: "Create a course" }));
  expect(dialog.getByRole("checkbox", { name: "Teaching notes" })).not.toBeChecked();
  expect(dialog.getByRole("checkbox", { name: "Seminar slides" })).toBeChecked();
  edit("Course code", "BIO101");
  edit("Course title", "Biology");
  click("Create course");
  await dialog.findByText("A course already uses this code. Enter a different code.");
  expect(dialog.getByLabelText("Course code")).toHaveFocus();
  click("Cancel");
  await waitFor(() => expect(trigger).toHaveFocus());
});

it.each(["Create a course", /Course for Seminar slides/])(
  "moves focus to assignment when the %s trigger disappears after a failed assignment",
  async (name) => {
    courses = [];
    items[0] = { ...source, courseCode: null };
    assign = async () => new Response(null, { status: 503 });
    open();
    const trigger = await screen.findByRole("button", { name });
    trigger.focus();
    fireEvent.click(trigger);
    edit("Course code", "BIO101");
    edit("Course title", "Biology");
    click("Create course");
    expect(await screen.findByRole("alert")).toHaveTextContent("BIO101 was created.");
    expect(trigger).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByText("Close", { selector: "button" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const fallback = screen.getByRole("button", { name: "Assign to a course" });
    await waitFor(() => expect(fallback).toHaveFocus());
  },
);

it("blocks dismissal during a batch and retries a failed request without recreating the course", async () => {
  courses = [];
  items[0] = { ...source, courseCode: null };
  const creation = vi.fn(addCourse);
  addCourse = creation;
  const assignment = vi.fn(assign).mockResolvedValueOnce(new Response(null, { status: 503 }));
  assign = assignment;
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Create a course" }));
  const held = holdRequest("/api/v1/sources");
  edit("Course code", "BIO101");
  edit("Course title", "Biology");
  click("Create course");
  await held.reached();
  const dialog = screen.getByRole("dialog");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(dialog).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  await held.release();
  expect(await screen.findByRole("alert")).toHaveTextContent("0 assigned, 2 could not be assigned");
  click("Retry assignment");
  await screen.findByText("2 sources added to BIO101.");
  expect(creation).toHaveBeenCalledOnce();
  expect(assignment.mock.calls[0]).toEqual(assignment.mock.calls[1]);
});

it("searches and selects unassigned sources for bulk assignment", async () => {
  open();
  await screen.findByRole("button", { name: "Assign to a course" });
  expect(screen.getByText("1 document has no course")).toBeVisible();
  items.push(
    ...Array.from({ length: 6 }, (_, i) => ({
      ...source,
      id: crypto.randomUUID(),
      title: "Chapter " + (i + 1),
      courseCode: null,
    })),
  );
  await act(() => reload());
  expect(screen.getByText("7 documents have no course")).toBeVisible();
  click("Assign to a course");
  expect(screen.getByText("7 documents have no course")).toBeVisible();
  const form = within(screen.getByRole("dialog", { name: "Assign sources to a course" }));
  expect(form.getByLabelText("Course")).toHaveValue(course.code);
  edit("Find unassigned sources", "Chapter 4");
  expect(form.getAllByRole("checkbox")).toHaveLength(1);
  fireEvent.click(form.getByRole("checkbox", { name: "Chapter 4" }));
  expect(form.getByText("Sources to include (6 selected)")).toBeVisible();
  click("Assign sources");
  expect(await screen.findByText("6 sources added to CAT 304.")).toBeVisible();
  expect(items.find((item) => item.title === "Chapter 4")?.courseCode).toBeNull();
  const writes = fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH");
  expect(writes.map(([url]) => url)).toEqual(["/api/v1/sources"]);
  expect(screen.getByText("1 document has no course")).toBeVisible();
});

it("keeps dismissal per account and tolerates unavailable local storage", async () => {
  courses = [];
  const suggestion = "Organise your library by course";
  const firstAccount = account;
  const firstPage = open();
  await screen.findByText(suggestion);
  click("Dismiss course suggestion");
  firstPage.unmount();
  const restored = open();
  await screen.findByRole("button", { name: "Teaching notes" });
  expect(screen.queryByText(suggestion)).toBeNull();
  restored.unmount();
  account = crypto.randomUUID();
  setWorkspaceUser(account);
  const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage disabled");
  });
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage disabled");
  });
  try {
    open();
    await screen.findByText(suggestion);
    click("Dismiss course suggestion");
    expect(screen.queryByText(suggestion)).toBeNull();
    expect(account).not.toBe(firstAccount);
  } finally {
    get.mockRestore();
    set.mockRestore();
  }
});

it("leads an empty library with upload and restores focus after closing the upload dialog", async () => {
  courses = [];
  items = [];
  open();
  expect(await screen.findByText("Your library is empty")).toBeVisible();
  expect(screen.queryByLabelText("Search sources")).toBeNull();
  expect(screen.queryByText("Organise your library by course")).toBeNull();
  const manage = screen.getByRole("button", { name: "Manage courses" });
  const uploadTrigger = screen.getByRole("button", { name: "Upload document" });
  expect(
    manage.compareDocumentPosition(uploadTrigger) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  uploadTrigger.focus();
  fireEvent.click(uploadTrigger);
  const dialog = screen.getByRole("dialog", { name: "Upload documents" });
  expect(dialog).toHaveClass("max-sm:h-dvh");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(uploadTrigger).toHaveFocus());
});

it("uses derived status and length, and hides a duplicate file name", async () => {
  items[0] = {
    ...source,
    title: "Teaching notes",
    fileName: "Teaching_notes.pdf",
    status: "ready",
    warningCount: 0,
  };
  items.push({
    ...source,
    id: crypto.randomUUID(),
    title: "Unreadable scan",
    readiness: { state: "unusable", reasons: [] },
    contentSummary: { unit: "section", count: 8 },
  });
  items.push({
    ...source,
    id: crypto.randomUUID(),
    title: "Older source",
    readiness: undefined,
    contentSummary: undefined,
  });
  open();
  const row = (name: string) => within(screen.getByRole("button", { name }).closest("li")!);
  await screen.findByRole("button", { name: "Teaching notes" });
  expect(row("Teaching notes").getByText("16 pages")).toBeVisible();
  expect(row("Teaching notes").queryByText("Teaching_notes.pdf")).toBeNull();
  expect(screen.getByRole("button", { name: "Teaching notes" })).toHaveAccessibleDescription(
    "Needs check Pages 2 to 3, 5, 7 and 6 more could not be read. 1 more issue.",
  );
  expect(row("Seminar slides").getByText("Ready")).toBeVisible();
  expect(row("Seminar slides").getByText("1 slide")).toBeVisible();
  expect(row("Unreadable scan").getByText("No usable content")).toBeVisible();
  expect(row("Unreadable scan").getByText("8 sections")).toBeVisible();
  expect(row("Older source").getByText("Status unavailable")).toBeVisible();
});

it("shows a structural overview immediately, refreshes it on focus and folds long outlines", async () => {
  const overview: SourceOverview = {
    origin: "structural",
    summary: "Structural summary of motion.",
    topics: ["Motion", "Measurements"],
    sections: document.segments.map(({ id }, index) => ({
      title: "Topic " + (index + 1),
      summary: "Lesson summary " + (index + 1),
      keyConcepts: ["Velocity", "Time"],
      location: { unit: "page", from: index + 1, to: index + 2 },
      segmentIds: [id],
      characterCount: 36,
    })),
  };
  detailFields = { ...detailFields, overview };
  open("/sources?open=" + sourceId);
  await screen.findByRole("region", { name: "What this covers" });
  expect(screen.queryByText("Structural summary of motion.")).toBeNull();
  const outline = within(screen.getByRole("region", { name: "What this covers" }));
  expect(outline.queryByRole("list", { name: "Topics" })).toBeNull();
  expect(outline.getByText("Pages 1 to 2")).toBeVisible();
  expect(outline.queryByText("Lesson summary 8")).toBeNull();
  expect(outline.queryByText(/Velocity/)).toBeNull();
  expect(outline.queryByText("Topic 9")).toBeNull();
  click("Show all 12 sections");
  expect(outline.getByText("Topic 12")).toBeVisible();
  click("Show fewer sections");
  expect(outline.queryByText("Topic 9")).toBeNull();
  detailFields = {
    ...detailFields,
    overview: { ...overview, origin: "ai", summary: "Updated course overview." },
  };
  fireEvent.focus(window);
  expect(await outline.findByText("Updated course overview.")).toBeVisible();
  expect(outline.getByRole("list", { name: "Topics" })).toHaveTextContent("Measurements");
  expect(outline.getByText("Lesson summary 8")).toBeVisible();
  expect(outline.getAllByText(/Velocity/)).toHaveLength(8);
});

it("assigns a course directly from a library row and opens course management from the library", async () => {
  open();
  const trigger = await screen.findByRole("button", {
    name: "Course for Seminar slides, No course",
  });
  expect(trigger.parentElement?.closest("button")).toBeNull();
  fireEvent.click(trigger);
  const menu = within(screen.getByRole("dialog", { name: "Course for Seminar slides" }));
  fireEvent.change(menu.getByLabelText("Assign to course"), { target: { value: course.code } });
  fireEvent.click(menu.getByRole("button", { name: "Save assignment" }));
  expect(
    await screen.findByRole("button", { name: "Course for Seminar slides, " + course.code }),
  ).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Manage courses");
  const dialog = within(screen.getByRole("dialog", { name: "Manage courses" }));
  expect(dialog.getByText("2 sources")).toBeVisible();
  expect(dialog.queryByText("0 drafts", { exact: false })).toBeNull();
});

it("keeps the elapsed clock out of progress announcements", () => {
  vi.useFakeTimers();
  try {
    render(
      <Steps
        steps={[{ id: "text", label: "Reading text and structure", state: "active" }]}
        startedAt={Date.now() - 24_000}
      />,
    );
    expect(screen.getByText("24s")).toHaveAttribute("aria-hidden", "true");
    act(() => vi.advanceTimersByTime(41_000));
    expect(screen.getByText("1m 05s")).toBeVisible();
    expect(screen.getByRole("listitem")).toHaveAttribute("aria-current", "step");
  } finally {
    vi.useRealTimers();
  }
});

it("loads all pages, filters the library, and respects deep links to extracted content", async () => {
  retrieved = {
    ...document,
    segments: [
      ...document.segments,
      {
        id: crypto.randomUUID(),
        text: "Another line on the same page",
        locator: { kind: "pdf-page", pageNumber: 11 },
      },
    ],
  };
  open("/sources?open=" + sourceId + "&page=11");
  expect(await screen.findByRole("dialog", { name: "Teaching notes" })).toBeVisible();
  expect(await screen.findByText(/^Part 11/)).toBeVisible();
  expect(
    within(screen.getByRole("article", { name: "Page 11" })).getByText(
      /Another line on the same page/,
    ),
  ).toBeVisible();
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.queryByText("Part 1")).toBeNull();
  const issues = screen.getByRole("list", { name: "Reading issues" });
  expect(issues).toHaveTextContent(
    "Pages 2 to 3, 5, 7, 9 to 11, 13 to 14, and 16 could not be read.",
  );
  expect(issues).toHaveTextContent("An image could not be read. Page 3.");
  expect(screen.getByText("Check your original document or upload a clearer copy.")).toBeVisible();
  expect(screen.getByRole("list", { name: "Reading notes" })).toHaveTextContent(
    "Some small details",
  );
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
  const extracted = screen.getByRole("heading", { name: "Extracted content" });
  const scrollToExcerpt = vi.fn();
  extracted.scrollIntoView = scrollToExcerpt;
  click("Previous");
  expect(screen.getByText("Part 10")).toBeVisible();
  expect(extracted).toHaveFocus();
  expect(scrollToExcerpt).toHaveBeenNthCalledWith(1, { block: "start" });
  click("Next");
  expect(screen.getByText(/^Part 11/)).toBeVisible();
  expect(extracted).toHaveFocus();
  expect(scrollToExcerpt).toHaveBeenNthCalledWith(2, { block: "start" });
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

/** jsdom has no layout or modal focus, so record scrolls and focus the first button as browsers do. */
function trackReveals() {
  const reveals: { heading: string | null; shown: boolean; options: unknown }[] = [];
  const dialog = HTMLDialogElement.prototype;
  const saved = {
    showModal: Object.getOwnPropertyDescriptor(dialog, "showModal"),
    scroll: Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView"),
  };
  Object.defineProperty(dialog, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
      this.querySelector("button")?.focus();
    },
  });
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value(this: Element, options: unknown) {
      const shown = this.closest("dialog")?.open ?? false;
      reveals.push({ heading: this.textContent, shown, options });
    },
  });
  onTestFinished(() => {
    if (saved.showModal) Object.defineProperty(dialog, "showModal", saved.showModal);
    else Reflect.deleteProperty(dialog, "showModal");
    if (saved.scroll) Object.defineProperty(Element.prototype, "scrollIntoView", saved.scroll);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });
  return reveals;
}
const revealed = { heading: "Extracted content", shown: true, options: { block: "start" } };

it.each([1, 6])("scrolls to cited page %i once its details load", async (page) => {
  const reveals = trackReveals();
  const details = holdRequest("/api/v1/sources/" + sourceId);
  open("/sources?open=" + sourceId + "&page=" + page);
  await screen.findByRole("dialog", { name: "Teaching notes" });
  await details.reached();
  expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  expect(reveals).toEqual([]);
  await details.release();
  expect(await screen.findByRole("article", { name: "Page " + page })).toBeVisible();
  await waitFor(() => expect(reveals).toEqual([revealed]));
  expect(screen.getByRole("heading", { name: "Extracted content" })).toHaveFocus();

  fireEvent.focus(window);
  await act(() => reload());
  expect(reveals).toHaveLength(1);
});

it("scrolls to a cited page after the drawer opens when its details are already available", () => {
  const reveals = trackReveals();
  render(
    <Drawer open title="Teaching notes" onClose={() => {}}>
      <EducatorEvidence source={document} location={6} />
    </Drawer>,
  );
  expect(screen.getByRole("article", { name: "Page 6" })).toBeVisible();
  expect(reveals).toEqual([revealed]);
  expect(screen.getByRole("heading", { name: "Extracted content" })).toHaveFocus();
});

it("keeps the cited heading focused when StrictMode reopens the drawer", () => {
  const reveals = trackReveals();
  function CitedDrawer() {
    const [params] = useSearchParams();
    return (
      <Drawer open title="Teaching notes" onClose={() => {}}>
        <EducatorEvidence source={document} location={Number(params.get("page"))} />
      </Drawer>
    );
  }
  render(
    <StrictMode>
      <MemoryRouter initialEntries={["/sources?page=6"]}>
        <CitedDrawer />
      </MemoryRouter>
    </StrictMode>,
  );
  expect(screen.getByRole("article", { name: "Page 6" })).toBeVisible();
  expect(reveals).toContainEqual(revealed);
  expect(screen.getByRole("heading", { name: "Extracted content" })).toHaveFocus();
});

it.each(["", "&page=-2", "&page=abc", "&page=2.5", "&page=99"])(
  "stays at the top of the source when the address has no matching page (%j)",
  async (suffix) => {
    const reveals = trackReveals();
    open("/sources?open=" + sourceId + suffix);
    const toggle = await screen.findByRole("button", { name: "Show extracted content" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("article")).toBeNull();
    expect(reveals).toEqual([]);
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  },
);

it("follows the cited page while the same source stays open", async () => {
  const reveals = trackReveals();
  let go!: ReturnType<typeof useNavigate>;
  function Navigation() {
    go = useNavigate();
    return null;
  }
  render(
    <MemoryRouter initialEntries={["/sources?open=" + sourceId]}>
      <UploadProvider>
        <Navigation />
        <SourcesPage />
      </UploadProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: "Show extracted content" });
  expect(reveals).toEqual([]);
  for (const page of [6, 11]) {
    act(() => void go("/sources?open=" + sourceId + "&page=" + page));
    expect(screen.getByRole("article", { name: "Page " + page })).toBeVisible();
    const toggle = screen.getByRole("button", { name: "Hide extracted content" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(screen.queryByRole("article")).toBeNull();
    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle).toHaveFocus();
    fireEvent.click(toggle);
  }
  expect(reveals).toEqual([revealed, revealed]);
  act(() => void go("/sources?open=" + sourceId));
  expect(screen.queryByRole("article")).toBeNull();
  expect(reveals).toHaveLength(2);
});

function delaySourceDetails() {
  const respond = fetcher.getMockImplementation()!;
  let sendDetails!: () => void;
  const details = new Promise<void>((resolve) => (sendDetails = resolve));
  fetcher.mockImplementation(async (input, init) => {
    if (input === "/api/v1/sources/" + sourceId) await details;
    return respond(input, init);
  });
  return sendDetails;
}

it("preserves a course assigned in another tab on a title-only save", async () => {
  items = [{ ...source, courseCode: null }];
  open("/sources?open=" + sourceId);
  await screen.findByRole("dialog", { name: "Teaching notes" });
  click("Edit title and course");
  edit("Title", "Revised notes");
  items = [source];
  click("Save changes");
  await screen.findByRole("dialog", { name: "Revised notes" });
  expect(items[0]?.courseCode).toBe(course.code);
});

it("does not pull focus from an edit started before the cited page loads", async () => {
  const reveals = trackReveals();
  const sendDetails = delaySourceDetails();
  open("/sources?open=" + sourceId + "&page=6");
  await screen.findByRole("dialog", { name: "Teaching notes" });
  click("Edit title and course");
  expect(screen.getByLabelText("Title")).toHaveFocus();
  sendDetails();
  expect(await screen.findByRole("article", { name: "Page 6" })).toBeVisible();
  expect(screen.getByLabelText("Title")).toHaveFocus();
  expect(reveals).toEqual([]);
});

it("selects the delayed cited page without interrupting a delete confirmation", async () => {
  const reveals = trackReveals();
  const sendDetails = delaySourceDetails();
  items = [{ ...source, courseCode: null }];
  courses = [];
  open("/sources?open=" + sourceId + "&page=6");
  await screen.findByRole("dialog", { name: "Teaching notes" });
  const deleteButton = screen.getByRole("button", { name: "Delete source" });
  deleteButton.focus();
  fireEvent.click(deleteButton);
  expect(screen.getByRole("heading", { name: "Delete this source?" })).toBeVisible();
  expect(globalThis.document.body).toHaveFocus();

  sendDetails();
  const citedPage = await screen.findByRole("article", { name: "Page 6" });
  const heading = screen.getByRole("heading", { name: "Extracted content" });
  expect(citedPage).toBeVisible();
  expect(heading).not.toHaveFocus();
  expect(reveals).toEqual([]);

  click("Cancel");
  expect(screen.queryByRole("heading", { name: "Delete this source?" })).toBeNull();
  expect(citedPage).toBeVisible();
  expect(heading).not.toHaveFocus();
  expect(reveals).toEqual([]);
});

it.each(["Previous source", "Next source", "Close", "Create quiz"])(
  "guards unsaved source changes before %s",
  async (action) => {
    if (action === "Previous source") items.reverse();
    open("/sources?open=" + sourceId);
    await screen.findByRole("link", { name: "Create quiz" });
    click("Edit title and course");
    edit("Category", "Tutorial");
    const leave = () =>
      fireEvent.click(
        screen.getByRole(action === "Create quiz" ? "link" : "button", { name: action }),
      );
    leave();
    const title = "Discard your changes to “Teaching notes”?";
    expect(screen.getByRole("dialog", { name: title })).toBeVisible();
    click("Keep editing");
    expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    expect(screen.getByLabelText("Category")).toHaveValue("Tutorial");
    leave();
    click("Discard changes");
    expect(screen.queryByRole("dialog", { name: "Teaching notes" })).toBeNull();
  },
);

it("offers generation for a source containing only structured visual evidence", async () => {
  const { ingestion, ...visual } = makeRichHybridSource(sourceId);
  const segmentEvidence = ingestion!.segmentEvidence.filter((entry) => entry.kind !== "text");
  detailFields = { readiness: ready, contentSummary: { unit: "page", count: 1 } };
  items[0] = { ...source, readiness: ready };
  retrieved = SourceDocumentSchema.parse({
    ...visual,
    segments: visual.segments.filter(({ id }) =>
      segmentEvidence.some((entry) => entry.segmentId === id),
    ),
    ingestion: { ...ingestion, segmentEvidence },
  });
  open("/sources?open=" + sourceId);
  expect(await screen.findByRole("link", { name: "Create quiz" })).toHaveAttribute(
    "href",
    "/quizzes/new?source=" + sourceId,
  );
  expect(screen.getByRole("button", { name: "Teaching notes" })).toHaveAccessibleDescription(
    "Ready",
  );
  expect(screen.getAllByRole("link", { name: /^Create / })).toHaveLength(3);
});

it("keeps docx source edits on failure and shows the server refusal after confirmed deletion", async () => {
  const fileName = "lecture.docx";
  items[0] = { ...source, format: "docx", fileName };
  retrieved = {
    ...document,
    format: "docx",
    fileName,
    segments: document.segments.map(({ id, text }, index) => ({
      id,
      text,
      locator: { kind: "docx-paragraph", paragraphNumber: index + 1 },
    })),
    warnings: [{ code: "UNREADABLE_CONTENT", message: "One figure could not be read." }],
  };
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
  await screen.findByRole("button", { name: "Show extracted content" });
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
});

it("asks before deleting unconfirmed exam plans and repeats the warning when they change", async () => {
  const header = "X-PaperForge-Unconfirmed-Plans";
  const sent: (string | null)[] = [];
  let answer = () => new Response(null, { status: 204 });
  const warn = (message: string, confirmation: string) => () =>
    Response.json(
      { error: { code: "HTTP_ERROR", message } },
      { status: 409, headers: { [header]: confirmation } },
    );
  removal = (init) => {
    sent.push(new Headers(init?.headers).get(header));
    return answer();
  };
  answer = warn("It has an unconfirmed exam plan, “Final”.", "first");
  open("/sources?open=" + sourceId);
  await screen.findByRole("button", { name: "Show extracted content" });
  click("Delete source");
  click("Confirm deletion");
  expect(await screen.findByText(/unconfirmed exam plan, “Final”/)).toBeVisible();
  click("Keep source");
  expect(screen.queryByText(/“Final”/)).toBeNull();
  expect(sent).toEqual([null]);

  click("Confirm deletion");
  await screen.findByText(/“Final”/);
  answer = warn("It has an unconfirmed exam plan, “Resit”.", "second");
  click("Delete source anyway");
  expect(await screen.findByText(/“Resit”/)).toBeVisible();
  answer = () =>
    Response.json(
      { error: { code: "HTTP_ERROR", message: "Used by the exam “Final”." } },
      { status: 409 },
    );
  click("Delete source anyway");
  expect(await screen.findByText("Used by the exam “Final”.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Delete source anyway" })).toBeNull();
  expect(sent).toEqual([null, null, "first", "second"]);

  answer = warn("It has an unconfirmed exam plan, “Resit”.", "third");
  click("Confirm deletion");
  await screen.findByText(/“Resit”/);
  answer = () => {
    items = items.filter((item) => item.id !== sourceId);
    return new Response(null, { status: 204 });
  };
  click("Delete source anyway");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent.slice(4)).toEqual([null, "third"]);
});

it("shows the AI disclosure and uploads sequentially, respecting the text-only choice", async () => {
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
      return Response.json({ jobId: lastJob, status: "completed", sourceId: lastSource });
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
  open("/sources?upload=1&course=" + encodeURIComponent(course.code));
  const dialog = screen.getByRole("dialog", { name: "Upload documents" });
  const dialogScope = within(dialog);
  // The setting and what it means are visible without opening anything.
  const consent = await dialogScope.findByRole("checkbox", {
    name: "Read figures and scanned pages",
  });
  expect(consent).toBeVisible();
  expect(
    dialogScope.getByText(/Images and text from your documents are sent to the AI service/),
  ).toBeVisible();
  expect(consent).toHaveAccessibleDescription(/^Slower\. .*sent to the AI service/);
  expect(dialogScope.getByRole("button", { name: "Cancel" })).toBeVisible();
  expect(dialogScope.getByLabelText("Add to course")).toHaveValue(course.code);
  expect(consent).toBeChecked();
  fireEvent.click(consent);
  await choose("broken.docx");
  expect(consent).not.toBeChecked();
  expect(consent).toHaveAccessibleDescription(
    /^Faster, but figures and scanned pages are not read\. Text only\./,
  );
  expect(dialogScope.getByText(/Nothing is sent to the AI service during upload/)).toBeVisible();
  click("Upload");
  expect(await dialogScope.findByText("This Office file is damaged.")).toBeVisible();
  click("Remove broken");
  await choose("scan.pdf", "unrecognized.txt", "after.pptx");
  expect(await dialogScope.findByText("Choose a PDF, DOCX or PPTX file.")).toBeVisible();
  fireEvent.click(dialogScope.getByRole("checkbox"));
  try {
    vi.useFakeTimers();
    click("Upload");
    await advance(0);
    expect(dialogScope.getByText("Reading page images, 1 of 3")).toBeVisible();
    expect(dialogScope.getByText("Waiting")).toBeVisible();
    expect(dialogScope.getByText("Document 1 of 2")).toBeVisible();
    expect(order).toEqual(["broken.docx", jobId, "scan.pdf", nextJob]);
    await advance(500);
    expect(
      dialogScope.getByText("2 documents added. 1 needs a check. 1 couldn't be added."),
    ).toBeVisible();
    expect(dialogScope.getByRole("button", { name: "Close" })).toBeVisible();
    expect(dialogScope.getByText("16 pages")).toBeVisible();
    expect(dialogScope.getByText("1 slide")).toBeVisible();
    expect(dialogScope.getByText(/Pages 2 to 3, 5, 7 and 6 more could not be read/)).toBeVisible();
    expect(within(dialog).getByText("Needs check")).toBeVisible();
    for (const [kind, path] of [
      ["exam", "exams"],
      ["quiz", "quizzes"],
      ["slides", "slides"],
    ]) {
      expect(within(dialog).getByRole("link", { name: "Create " + kind })).toHaveAttribute(
        "href",
        "/" + path + "/new?source=" + sourceId + "&source=" + lastSource,
      );
    }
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
      fetcher.mock.calls
        .filter(
          ([url, init]) => String(url).startsWith("/api/v1/sources/") && init?.method === "PATCH",
        )
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels the admitted job without starting the next file", async () => {
  const uploads = vi.fn(() => Response.json({ jobId, status: "queued" }, { status: 202 }));
  upload = uploads;
  job = (id, method) =>
    Response.json({ jobId: id, status: method === "DELETE" ? "cancelled" : "extracting" });
  try {
    await startUpload("reading.pptx", "next.docx");
    expect(screen.getByText("Reading text and structure")).toBeVisible();
    expect(screen.queryByText("Reading figures and scans")).toBeNull();
    click("Cancel uploads");
    await advance(500);
    expect(screen.getByText("Cancelled")).toBeVisible();
    expect(uploads).toHaveBeenCalledOnce();
    expect(
      fetcher.mock.calls.some(
        ([url, init]) => url === "/api/v1/ingestion-jobs/" + jobId && init?.method === "DELETE",
      ),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("aborts polling if the upload provider unmounts", async () => {
  const sent = successfulUpload();
  const fallback = fetcher.getMockImplementation()!;
  let polling: AbortSignal | null | undefined;
  fetcher.mockImplementation(async (url, init) => {
    if (url !== "/api/v1/ingestion-jobs/" + jobId) return fallback(url, init);
    polling = init?.signal;
    return new Promise<Response>((_, reject) => {
      polling?.addEventListener("abort", () => reject(polling?.reason), { once: true });
    });
  });
  const page = open("/sources?upload=1");
  await choose("first.pdf", "later.pdf");
  click("Upload");
  await waitFor(() => expect(polling?.aborted).toBe(false));
  page.unmount();
  expect(polling?.aborted).toBe(true);
  expect(sent).toEqual(["A:first.pdf"]);
});

it("appends replacements, keeps finished rows and applies changed settings to new uploads", async () => {
  const uploads: string[] = [];
  upload = (url, init) => {
    const file = (init?.body as FormData).get("file") as File;
    uploads.push(file.name);
    const replacement = file.name === "replacement.pdf";
    expect(new Headers(init?.headers).get(INGESTION_EXTRACTION_MODE_HEADER)).toBe(
      replacement ? "hybrid" : null,
    );
    expect(url).toBe("/api/v1/sources/upload" + (replacement ? "?courseCode=CAT+304" : ""));
    return Response.json(
      {
        status: "queued",
        jobId: replacement ? lastJob : file.name === "saved.pdf" ? jobId : nextJob,
      },
      { status: 202 },
    );
  };
  job = (id) =>
    Response.json(
      id === nextJob
        ? {
            jobId: id,
            status: "failed",
            failure: { code: "EXTRACTION_FAILED", message: "The file could not be read." },
          }
        : {
            jobId: id,
            status: "completed",
            sourceId: id === lastJob ? sourceId : lastSource,
          },
    );
  open("/sources?upload=1");
  await choose("saved.pdf", "bad.pdf");
  fireEvent.click(screen.getByRole("checkbox"));
  click("Upload");
  expect(await screen.findByText("The file could not be read.")).toBeVisible();
  expect(screen.queryByText("Saved to your library")).toBeNull();
  const dialog = within(screen.getByRole("dialog"));
  const courseSelect = dialog.getByLabelText("Add to course");
  expect(dialog.getByRole("button", { name: "Add more files" })).toBeEnabled();
  expect(courseSelect).toBeEnabled();
  await choose("replacement.pdf");
  expect(dialog.getByText("saved")).toBeVisible();
  expect(dialog.getByText("bad")).toBeVisible();
  click("Remove bad");
  fireEvent.change(courseSelect, { target: { value: course.code } });
  fireEvent.click(dialog.getByRole("checkbox"));
  click("Upload");
  expect(await dialog.findByRole("link", { name: "Create quiz" })).toHaveAttribute(
    "href",
    "/quizzes/new?source=" + lastSource + "&source=" + sourceId,
  );
  expect(uploads).toEqual(["saved.pdf", "bad.pdf", "replacement.pdf"]);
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
  const toggle = await screen.findByRole("button", { name: "Show extracted content" });
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText("Images from this document")).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("/assets/"))).toBe(false);
  fireEvent.click(toggle);
  const table = await screen.findByRole("table");
  expect(
    globalThis.document.getElementById(toggle.getAttribute("aria-controls")!),
  ).toContainElement(table);
  expect(within(table).getByRole("columnheader", { name: "Reading" })).toBeVisible();
  expect(within(table).getByText("20.0")).toBeVisible();
  expect(within(table).getByLabelText("Empty cell")).toBeVisible();
  expect(within(table).getByText("Unreadable")).toBeVisible();
  expect(screen.getByText("Approximate expression")).toBeVisible();
  expect(screen.getByRole("math", { name: "E = mc²" })).toBeVisible();
  expect(screen.getByText("Enrollment Trend")).toBeVisible();
  expect(screen.queryByText("test-image-service")).toBeNull();
  fireEvent.click(screen.getByText("Images from this document"));
  expect(await screen.findByRole("img", { name: "Table 1. Readings" })).toHaveAttribute(
    "src",
    "blob:visual-check",
  );
  click("Close");
  expect(revoke).toHaveBeenCalledWith("blob:visual-check");
});

it("shows the original line once when the overview excludes a repeated image reading", async () => {
  const base = makeRichHybridSource(sourceId);
  const ingestion = base.ingestion!;
  const original = base.segments[0]!;
  const visual = ingestion.segmentEvidence.find((entry) => entry.kind === "figure")!;
  const repeat: SourceSegmentEvidence = {
    segmentId: crypto.randomUUID(),
    origin: "ai",
    kind: "text",
    aiProvenance: visual.aiProvenance,
    provenance: visual.provenance,
    recoveredText: original.text,
    visualAssetIds: visual.visualAssetIds,
  };
  retrieved = SourceDocumentSchema.parse({
    ...base,
    segments: [
      ...base.segments,
      { ...original, id: repeat.segmentId, text: projectSourceSegmentText(repeat) },
    ],
    ingestion: { ...ingestion, segmentEvidence: [...ingestion.segmentEvidence, repeat] },
  });
  detailFields = {
    ...detailFields,
    overview: {
      origin: "structural",
      summary: "A lab exercise with measurements.",
      topics: [],
      sections: [
        {
          title: "Lab exercise",
          keyConcepts: [],
          segmentIds: base.segments.map(({ id }) => id),
          characterCount: 100,
        },
      ],
    },
  };
  open("/sources?open=" + sourceId);
  await screen.findByRole("heading", { name: "Lab exercise" });
  expect(screen.queryByText("A lab exercise with measurements.")).toBeNull();
  click("Show extracted content");
  expect(screen.getAllByText(original.text)).toHaveLength(1);
  expect(screen.getByRole("table")).toBeVisible();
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
  fireEvent.click(await screen.findByRole("button", { name: "Show extracted content" }));
  fireEvent.click(await screen.findByText("Images from this document"));
  const image = () => screen.findByRole("img", { name: "Extracted document image" });
  expect(await image()).toHaveAttribute("src", "blob:image/jpeg");
  expect(screen.getByText("Slide 3", { selector: "figcaption strong" })).toBeVisible();
  click("Next visual");
  expect(await image()).toHaveAttribute("src", "blob:image/png");
  expect(revoke).toHaveBeenCalledWith("blob:image/jpeg");
  click("Close");
  expect(revoke).toHaveBeenCalledWith("blob:image/png");
});

it("retries saved source details without uploading the file again", async () => {
  const sent = successfulUpload();
  const fallback = fetcher.getMockImplementation()!;
  let available = false;
  fetcher.mockImplementation(async (url, init) =>
    url === "/api/v1/sources/" + sourceId && !available
      ? new Response(null, { status: 503 })
      : fallback(url, init),
  );
  open("/sources?upload=1");
  await choose("reading.pptx");
  click("Upload");
  expect(await screen.findByText("Could not check saved source")).toBeVisible();
  available = true;
  click("Retry source details");
  expect(await screen.findByRole("link", { name: "Create exam" })).toBeVisible();
  expect(sent).toEqual(["A:reading.pptx"]);
});

function successfulUpload() {
  const sent: string[] = [];
  const owner = account;
  upload = (_, init) => {
    const file = (init?.body as FormData).get("file") as File;
    sent.push((account === owner ? "A" : "B") + ":" + file.name);
    return Response.json({ jobId, status: "queued" }, { status: 202 });
  };
  job = () => Response.json({ jobId, status: "completed", sourceId });
  return sent;
}

it.each(["other account", "sign out", "local switch"])(
  "stops queued uploads on %s while reading the first source",
  async (change) => {
    const sent = successfulUpload();
    const fallback = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (url === "/api/v1/sources/" + sourceId) {
        account = change === "sign out" ? null : crypto.randomUUID();
        if (change === "local switch") setWorkspaceUser(account);
      }
      return fallback(url, init);
    });
    open("/sources?upload=1");
    await choose("a.pdf", "private.pdf");
    click("Upload");
    await screen.findByRole("button", { name: "Close" });
    expect(sent).toEqual(["A:a.pdf"]);
    expect(screen.queryByText("private.pdf")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("1 file not uploaded");
    expect(screen.getByRole("alert")).toHaveTextContent(
      change === "sign out" ? /signed out/i : /another account/i,
    );
    expect(screen.queryByRole("button", { name: /^Upload$|Retry uploads/ })).toBeNull();
  },
);

it.each(["account switch", "sign out"])(
  "distinguishes an accepted upload from an unsent file after a 404 on %s",
  async (change) => {
    const sent = successfulUpload();
    job = () => {
      account = change === "sign out" ? null : crypto.randomUUID();
      return new Response(null, { status: 404 });
    };
    open("/sources?upload=1");
    await choose("a.pdf", "private.pdf");
    click("Upload");
    await screen.findByRole("dialog", { name: "Upload stopped" });
    expect(sent).toEqual(["A:a.pdf"]);
    expect(screen.queryByText("a.pdf")).toBeNull();
    const accepted = screen.getByText(/1 file uploaded before/i);
    expect(accepted).not.toHaveTextContent("Not uploaded");
    expect(accepted).toHaveTextContent(
      change === "sign out"
        ? /uploaded before you signed out/i
        : /uploaded before you switched accounts/i,
    );
    expect(accepted).toHaveTextContent(/check .*library/i);
    expect(screen.queryByText("private.pdf")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("1 file not uploaded");
  },
);

it("reports the accepted last file without claiming any files were left unsent", async () => {
  successfulUpload();
  job = () => {
    account = crypto.randomUUID();
    return new Response(null, { status: 404 });
  };
  open("/sources?upload=1");
  await choose("last.pdf");
  click("Upload");
  await screen.findByRole("dialog", { name: "Upload stopped" });
  expect(screen.getByText(/1 file uploaded before/i)).toBeVisible();
  expect(screen.queryByText(/not uploaded/i)).toBeNull();
});

it("remembers acceptance after a missing job is cleared and the account changes before retry", async () => {
  const sent = successfulUpload();
  job = () => new Response(null, { status: 404 });
  open("/sources?upload=1");
  await choose("a.pdf");
  click("Upload");
  await screen.findByRole("button", { name: "Retry uploads" });
  account = crypto.randomUUID();
  click("Retry uploads");
  await screen.findByRole("dialog", { name: "Upload stopped" });
  expect(sent).toEqual(["A:a.pdf"]);
  expect(screen.getByText(/1 file uploaded before/i)).toBeVisible();
  expect(screen.queryByText(/not uploaded/i)).toBeNull();
});

it("retries progress without re-uploading when the account check after a 404 fails", async () => {
  const sent = successfulUpload();
  const fallback = fetcher.getMockImplementation()!;
  job = () => {
    fetcher.mockImplementation(async (url, init) =>
      url === "/api/v1/auth/me" ? new Response(null, { status: 503 }) : fallback(url, init),
    );
    return new Response(null, { status: 404 });
  };
  open("/sources?upload=1");
  await choose("a.pdf");
  click("Upload");
  await screen.findByText(/could not check your sign-in/i);
  fetcher.mockImplementation(fallback);
  job = () => Response.json({ jobId, status: "completed", sourceId });
  click("Retry progress");
  await screen.findByRole("link", { name: "Create quiz" });
  expect(sent).toEqual(["A:a.pdf"]);
});

it("keeps a processing failure retryable under the original account", async () => {
  const sent = successfulUpload();
  job = () =>
    Response.json({
      jobId,
      status: "failed",
      failure: { code: "EXTRACTION_FAILED", message: "Could not extract text." },
    });
  open("/sources?upload=1");
  await choose("a.pdf");
  click("Upload");
  expect(await screen.findByText("Could not extract text.")).toBeVisible();
  job = () => Response.json({ jobId, status: "completed", sourceId });
  click("Retry uploads");
  await screen.findByRole("link", { name: "Create quiz" });
  expect(sent).toEqual(["A:a.pdf", "A:a.pdf"]);
});

it("retries a failed sign-in check without sending the file first", async () => {
  const sent = successfulUpload();
  const fallback = fetcher.getMockImplementation()!;
  let fail = true;
  fetcher.mockImplementation(async (url, init) => {
    if (url === "/api/v1/auth/me" && fail) return new Response(null, { status: 503 });
    return fallback(url, init);
  });
  open("/sources?upload=1");
  await choose("private.pdf");
  click("Upload");
  await screen.findByRole("button", { name: "Close" });
  expect(sent).toEqual([]);
  expect(within(screen.getByText("private").closest("li")!).getByRole("alert")).toHaveTextContent(
    /could not check your sign-in/i,
  );
  fail = false;
  click("Retry uploads");
  await screen.findByRole("link", { name: "Create quiz" });
  expect(sent).toEqual(["A:private.pdf"]);
});

it("returns from an upload hand-off to the library without reopening the uploader", async () => {
  successfulUpload();
  function Quiz() {
    const navigate = useNavigate();
    return <button onClick={() => navigate(-1)}>Back</button>;
  }
  render(
    <MemoryRouter initialEntries={["/sources?upload=1"]}>
      <UploadProvider>
        <Routes>
          <Route path="/sources" element={<SourcesPage />} />
          <Route path="/quizzes/new" element={<Quiz />} />
        </Routes>
      </UploadProvider>
    </MemoryRouter>,
  );
  await choose("lecture.pdf");
  click("Upload");
  fireEvent.click(await screen.findByRole("link", { name: "Create quiz" }));
  click("Back");
  expect(await screen.findByRole("button", { name: "Teaching notes" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});

function warnsOnReload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function holdJobs() {
  const pending: ((value: Response) => void)[] = [];
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url !== "/api/v1/ingestion-jobs/" + jobId) return fallback(url, init);
    return new Promise<Response>((resolve) => pending.push(resolve));
  });
  return async (response: Response) => {
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending.shift()!(response));
  };
}

it("continues across routes, appends files in order and warns on reload only during a run", async () => {
  const sent = successfulUpload();
  const finish = holdJobs();
  items = [];
  function Navigation() {
    const navigate = useNavigate();
    return (
      <>
        <button onClick={() => navigate("/quizzes/new")}>New quiz</button>
        <button onClick={() => navigate("/sources")}>Library</button>
      </>
    );
  }
  render(
    <MemoryRouter initialEntries={["/sources"]}>
      <UploadProvider>
        <Navigation />
        <Routes>
          <Route path="/sources" element={<SourcesPage />} />
          <Route path="/quizzes/new" element={<h1>Quiz composer</h1>} />
        </Routes>
      </UploadProvider>
    </MemoryRouter>,
  );
  click("Upload document");
  await choose("one.pdf");
  expect(warnsOnReload()).toBe(false);
  click("Upload");
  await screen.findByText("Reading text and structure");
  expect(warnsOnReload()).toBe(true);
  fireEvent.change(screen.getByLabelText("Documents"), {
    target: {
      files: ["one.pdf", "two.pdf"].map((name) => new File(["fixture"], name, { lastModified: 1 })),
    },
  });
  expect(screen.getByText("Document 1 of 2")).toBeVisible();
  click("Continue in background");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(warnsOnReload()).toBe(true);
  expect(sent).toEqual(["A:one.pdf"]);
  items = [source];
  await finish(Response.json({ jobId, status: "completed", sourceId }));
  expect(await screen.findByRole("button", { name: "Teaching notes" })).toBeVisible();
  expect(screen.getByText("one added. Needs check.")).toHaveAttribute("role", "status");
  click("New quiz");
  expect(await screen.findByRole("heading", { name: "Quiz composer" })).toBeVisible();
  click("Reading 2 of 2 documents");
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: true, cancelable: true }));
  click("Reading 2 of 2 documents");
  click("Dismiss upload dialog");
  expect(sent).toEqual(["A:one.pdf", "A:two.pdf"]);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  await finish(Response.json({ jobId, status: "completed", sourceId: lastSource }));
  expect(await screen.findByText("2 documents added. 1 needs a check.")).toBeVisible();
  expect(warnsOnReload()).toBe(false);
  click("Library");
  click("Open");
  expect(await screen.findByText("two")).toBeVisible();
  click("Close");
  expect(screen.queryByText(/documents added/)).toBeNull();
});

it.each(["switch", "sign out"])("stops a hidden queue after a local account %s", async (change) => {
  const sent = successfulUpload();
  const finish = holdJobs();
  open("/sources?upload=1");
  await choose("first.pdf", "later.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  click("Continue in background");
  act(() => setWorkspaceUser(change === "switch" ? crypto.randomUUID() : null));
  expect(await screen.findByRole("dialog", { name: "Upload stopped" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("1 file not uploaded");
  expect(screen.queryByText(/first.pdf|later.pdf/)).toBeNull();
  expect(screen.getByText(/1 file uploaded before/i)).toBeVisible();
  await finish(Response.json({ jobId, status: "completed", sourceId }));
  expect(sent).toEqual(["A:first.pdf"]);
  expect(warnsOnReload()).toBe(false);
});

it("stops warning on reload in the same update that shows the run has ended", async () => {
  successfulUpload();
  job = (_, method) =>
    Response.json({ jobId, status: method === "DELETE" ? "cancelled" : "extracting" });
  open("/sources?upload=1");
  await choose("lecture.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  expect(warnsOnReload()).toBe(true);
  // A mutation observer runs straight after the update, before React's deferred effects.
  const warned = new Promise<boolean>((resolve) => {
    const observer = new MutationObserver(() => {
      if (!screen.queryByText("Cancelled")) return;
      observer.disconnect();
      resolve(warnsOnReload());
    });
    observer.observe(window.document.body, { childList: true, subtree: true });
  });
  click("Cancel uploads");
  expect(await warned).toBe(false);
});

it("reopens a hidden queue to cancel, retries the cancelled row and dismisses the result", async () => {
  const sent = successfulUpload();
  let retry = false;
  job = (_, method) =>
    Response.json(
      retry
        ? { jobId, status: "completed", sourceId }
        : { jobId, status: method === "DELETE" ? "cancelled" : "extracting" },
    );
  open("/sources?upload=1");
  await choose("first.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  click("Continue in background");
  click("Reading 1 of 1 document");
  click("Cancel uploads");
  await screen.findByText("Cancelled");
  expect(warnsOnReload()).toBe(false);
  retry = true;
  click("Retry uploads");
  click("Continue in background");
  await screen.findByText("1 document added. 1 needs a check.");
  click("Dismiss");
  expect(screen.queryByText(/document added/)).toBeNull();
  expect(sent).toEqual(["A:first.pdf", "A:first.pdf"]);
});

function queueUploads() {
  const sent: string[] = [];
  const names = new Map<string, string>();
  const states: Record<string, object> = {};
  upload = (_, init) => {
    const { name } = (init?.body as FormData).get("file") as File;
    const id = crypto.randomUUID();
    sent.push(name);
    names.set(id, name);
    return Response.json({ jobId: id, status: "queued" }, { status: 202 });
  };
  job = (id) =>
    Response.json({ jobId: id, status: "extracting", ...states[names.get(id) ?? "unknown"] });
  return { sent, states };
}
function addFiles(...names: string[]) {
  fireEvent.change(screen.getByLabelText("Documents"), {
    target: { files: names.map((name) => new File(["fixture"], name, { lastModified: 1 })) },
  });
}
function row(title: string) {
  return within(screen.getByText(title).closest("li")!);
}
const removeButton = (title: string) => screen.queryByRole("button", { name: "Remove " + title });
const cancelRequests = () => fetcher.mock.calls.filter(([, init]) => init?.method === "DELETE");
function holdRequest(path: string) {
  const fallback = fetcher.getMockImplementation()!;
  const requested = vi.fn();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  fetcher.mockImplementation(async (url, init) => {
    if (url === path) {
      requested();
      await held;
    }
    return fallback(url, init);
  });
  return {
    reached: () => waitFor(() => expect(requested).toHaveBeenCalled()),
    release: () => act(async () => release()),
  };
}

it("removes a waiting file mid-run and keeps results on the right documents", async () => {
  const { sent, states } = queueUploads();
  open("/sources?upload=1");
  await choose("one.pdf", "wrong.pdf", "three.pdf", "notes.txt");
  click("Upload");
  await screen.findByText("Reading text and structure");
  expect(screen.getByText("Document 1 of 3")).toBeVisible();
  expect(removeButton("one")).toBeNull();
  click("Remove notes");
  expect(screen.getByText("Document 1 of 3")).toBeVisible();
  click("Remove wrong");
  expect(screen.queryByText("wrong")).toBeNull();
  expect(screen.getByText("Document 1 of 2")).toBeVisible();
  addFiles("late.pdf");
  expect(screen.getByText("Document 1 of 3")).toBeVisible();
  expect(row("one").getByText("Reading text and structure")).toBeVisible();

  states["one.pdf"] = { status: "completed", sourceId };
  await screen.findByText("Document 2 of 3");
  expect(await row("one").findByText("Needs check")).toBeVisible();
  expect(await row("three").findByText("Reading text and structure")).toBeVisible();
  expect(removeButton("one")).toBeNull();
  expect(removeButton("three")).toBeNull();
  expect(removeButton("late")).toBeVisible();

  states["three.pdf"] = {
    status: "failed",
    failure: { code: "EXTRACTION_FAILED", message: "Could not extract text." },
  };
  states["late.pdf"] = { status: "completed", sourceId: lastSource };
  expect(await row("three").findByText("Could not extract text.")).toBeVisible();
  expect(await row("late").findByText("Ready")).toBeVisible();
  expect(row("late").queryByRole("alert")).toBeNull();
  expect(sent).toEqual(["one.pdf", "three.pdf", "late.pdf"]);
  expect(cancelRequests()).toEqual([]);
});

it("shows the count after a removal in the background status bar", async () => {
  const { states } = queueUploads();
  try {
    await startUpload("one.pdf", "wrong.pdf", "three.pdf");
    click("Remove wrong");
    click("Continue in background");
    expect(screen.getByRole("button", { name: "Reading 1 of 2 documents" })).toBeVisible();
    states["one.pdf"] = { status: "completed", sourceId };
    await advance(500);
    expect(screen.getByRole("button", { name: "Reading 2 of 2 documents" })).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("adds a removed file again in the same run and sends it once", async () => {
  const { sent, states } = queueUploads();
  states["again.pdf"] = { status: "completed", sourceId: lastSource };
  try {
    await startUpload("one.pdf", "again.pdf");
    click("Remove again");
    addFiles("again.pdf");
    expect(row("again").getByText("Waiting")).toBeVisible();
    expect(screen.getByText("Document 1 of 2")).toBeVisible();
    states["one.pdf"] = { status: "completed", sourceId };
    await advance(500);
    expect(screen.getByText(/2 documents added/)).toBeVisible();
    expect(sent).toEqual(["one.pdf", "again.pdf"]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["account", "/api/v1/auth/me", false],
  ["course", "/api/v1/courses", false],
  ["course", "/api/v1/courses", true],
])(
  "does not send a file removed during its %s check (%s, added again: %s)",
  async (_, path, addAgain) => {
    const { sent, states } = queueUploads();
    states["wrong.pdf"] = states["three.pdf"] = { status: "completed", sourceId: lastSource };
    open("/sources?upload=1&course=CAT+304");
    await screen.findByRole("option", { name: /CAT 304.*Assessment/ });
    await choose("wrong.pdf", "three.pdf");
    const check = holdRequest(path);
    click("Upload");
    await check.reached();
    expect(screen.getByText("Document 1 of 2")).toBeVisible();
    click("Remove wrong");
    expect(screen.getByText("Document 1 of 1")).toBeVisible();
    if (addAgain) addFiles("wrong.pdf");
    await check.release();
    await screen.findByText(addAgain ? "2 documents added." : "1 document added.");
    expect(sent).toEqual(addAgain ? ["three.pdf", "wrong.pdf"] : ["three.pdf"]);
  },
);

it("ends the run without an upload when the only file is removed as its turn starts", async () => {
  const { sent } = queueUploads();
  open("/sources?upload=1");
  await choose("wrong.pdf");
  const check = holdRequest("/api/v1/auth/me");
  click("Upload");
  await check.reached();
  click("Remove wrong");
  expect(screen.queryByText(/Document \d of/)).toBeNull();
  await check.release();
  expect(await screen.findByRole("button", { name: /Drop files here/ })).toBeVisible();
  expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  expect(sent).toEqual([]);
});

it("keeps a file added after the only file is removed as its turn starts", async () => {
  const { sent, states } = queueUploads();
  states["right.pdf"] = { status: "completed", sourceId: lastSource };
  open("/sources?upload=1");
  await choose("wrong.pdf");
  const check = holdRequest("/api/v1/auth/me");
  click("Upload");
  await check.reached();
  click("Remove wrong");
  click("Continue in background");
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  click("Uploading documents");
  addFiles("right.pdf");
  expect(screen.getByText("Document 1 of 1")).toBeVisible();
  click("Continue in background");
  expect(screen.getByRole("button", { name: "Reading 1 of 1 document" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  await check.release();
  expect(await screen.findByText("1 document added.")).toBeVisible();
  expect(sent).toEqual(["right.pdf"]);
});

it("keeps keyboard focus in the dialog when a remove button goes away", async () => {
  const { states } = queueUploads();
  open("/sources?upload=1");
  await choose("one.pdf", "two.pdf", "three.pdf", "four.pdf", "five.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  function removeFocused(title: string) {
    act(() => removeButton(title)!.focus());
    click("Remove " + title);
  }
  removeFocused("two");
  expect(removeButton("three")).toHaveFocus();
  removeFocused("five");
  expect(removeButton("four")).toHaveFocus();

  // The third file starts, so its own button goes away.
  act(() => removeButton("three")!.focus());
  states["one.pdf"] = { status: "completed", sourceId };
  await waitFor(() => expect(removeButton("three")).toBeNull());
  expect(removeButton("four")).toHaveFocus();
  removeFocused("four");
  expect(screen.getByRole("button", { name: "Add more files" })).toHaveFocus();

  addFiles("six.pdf");
  states["three.pdf"] = { status: "cancelling" };
  click("Cancel uploads");
  removeFocused("six");
  expect(screen.getByRole("button", { name: "Continue in background" })).toHaveFocus();
});

function failPolls(failure: () => Response) {
  let failing = true;
  const polls = vi.fn();
  const answer = job;
  job = (id, method) => {
    polls(method ?? "GET");
    return failing ? failure() : answer(id, method);
  };
  return { polls, recover: () => (failing = false) };
}
const outages: [string, () => Response][] = [
  ["a 502", () => new Response("Bad Gateway", { status: 502 })],
  ["a 503", () => new Response(null, { status: 503 })],
  [
    "a network failure",
    () => {
      throw new TypeError("Failed to fetch");
    },
  ],
];
// Files are chosen under real timers, because waitFor needs them.
async function startUpload(...names: string[]) {
  open("/sources?upload=1");
  await choose(...names);
  vi.useFakeTimers();
  click("Upload");
  await advance(0);
}
const advance = (time: number) => act(async () => vi.advanceTimersByTimeAsync(time));

it.each(outages)("keeps checking progress through %s without uploading again", async (_, fail) => {
  const { sent, states } = queueUploads();
  states["one.pdf"] = { status: "completed", sourceId };
  const { polls, recover } = failPolls(fail);
  try {
    await startUpload("one.pdf");
    expect(row("one").getByText("Connection lost. Trying again")).toBeVisible();
    await advance(500);
    await advance(999);
    expect(polls).toHaveBeenCalledTimes(2);
    recover();
    await advance(1);
    expect(polls).toHaveBeenCalledTimes(3);
    expect(screen.getByText("1 document added. 1 needs a check.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sent).toEqual(["one.pdf"]);
  } finally {
    vi.useRealTimers();
  }
});

it("reports a 502 that lasts and lets a background upload resume", async () => {
  const [, fail] = outages[0]!;
  const { sent, states } = queueUploads();
  states["one.pdf"] = { status: "completed", sourceId };
  const { polls, recover } = failPolls(fail);
  try {
    await startUpload("one.pdf", "two.pdf");
    click("Continue in background");
    await advance(23_000);
    expect(screen.getByRole("button", { name: "Reading 1 of 2 documents" })).toBeVisible();
    await advance(500);
    expect(polls).toHaveBeenCalledTimes(9);
    expect(screen.getByText("Could not check progress. Check uploads.")).toBeVisible();
    await advance(60_000);
    expect(polls).toHaveBeenCalledTimes(9);
    click("Open");
    expect(row("one").getByRole("alert")).toBeVisible();
    expect(row("two").getByText("Waiting")).toBeVisible();
    recover();
    click("Retry progress");
    await advance(0);
    expect(row("one").getByText("Needs check")).toBeVisible();
    expect(sent).toEqual(["one.pdf"]);
  } finally {
    vi.useRealTimers();
  }
});

it("recovers a background upload after a short outage", async () => {
  const { states } = queueUploads();
  states["one.pdf"] = { status: "completed", sourceId };
  const { recover } = failPolls(outages[0]![1]);
  try {
    await startUpload("one.pdf");
    click("Continue in background");
    await advance(500);
    recover();
    await advance(1000);
    expect(screen.getByText("1 document added. 1 needs a check.")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("reports a server error at once", async () => {
  queueUploads();
  const { polls } = failPolls(() => new Response(null, { status: 500 }));
  open("/sources?upload=1");
  await choose("one.pdf");
  click("Upload");
  expect(await screen.findByText("Could not check progress")).toBeVisible();
  expect(polls).toHaveBeenCalledOnce();
});

it.each(["reachable", "unreachable"])(
  "stops retrying as soon as the upload is cancelled with the server %s",
  async (server) => {
    const { sent, states } = queueUploads();
    states["one.pdf"] = { status: "cancelled" };
    const { polls, recover } = failPolls(outages[0]![1]);
    try {
      await startUpload("one.pdf", "two.pdf");
      await advance(500);
      expect(polls.mock.calls).toEqual([["GET"], ["GET"]]);
      if (server === "reachable") recover();
      click("Cancel uploads");
      await advance(0);
      expect(polls.mock.calls).toEqual([["GET"], ["GET"], ["DELETE"]]);
      expect(
        screen.getByText(server === "reachable" ? "Cancelled" : "Could not check progress"),
      ).toBeVisible();
      await advance(60_000);
      expect(polls).toHaveBeenCalledTimes(3);
      expect(sent).toEqual(["one.pdf"]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  ["the last retry", 9, 502],
  ["a check that hits a server error", 1, 500],
])("sends one cancel request when the user cancels during %s", async (_, held, status) => {
  queueUploads();
  const requests: string[] = [];
  let respond!: (response: Response) => void;
  const fallback = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (!String(url).startsWith("/api/v1/ingestion-jobs/")) return fallback(url, init);
    const jobId = String(url).split("/").at(-1);
    requests.push(init?.method ?? "GET");
    if (init?.method === "DELETE") return Response.json({ jobId, status: "cancelled" });
    if (requests.length < held) return new Response(null, { status: 502 });
    return new Promise<Response>((resolve) => {
      respond = resolve;
    });
  });
  try {
    await startUpload("one.pdf");
    // Each held check answers well inside the 5 second request timeout.
    await advance(held === 1 ? 0 : 23_500);
    expect(requests).toHaveLength(held);
    click("Cancel uploads");
    await act(async () => respond(new Response(null, { status })));
    await advance(0);
    expect(requests.filter((method) => method === "DELETE")).toHaveLength(1);
    expect(requests).toHaveLength(held + 1);
    expect(screen.getByText("Cancelled")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("stops retrying when the upload provider unmounts", async () => {
  queueUploads();
  const { polls } = failPolls(outages[0]![1]);
  try {
    await startUpload("one.pdf");
    cleanup();
    await advance(60_000);
    expect(polls).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

const waitingText = "Waiting for another upload to finish…";
/** Refuses uploads as busy until `free` is called. */
function busyServer(retryAfter?: string) {
  const { sent, states } = queueUploads();
  const accept = upload;
  const attempts: string[] = [];
  let busy = true;
  upload = (url, init) => {
    attempts.push(((init?.body as FormData).get("file") as File).name);
    if (!busy) return accept(url, init);
    return Response.json(
      { error: { code: "INGESTION_BUSY", message: "PaperForge is reading another document." } },
      { status: 409, headers: retryAfter ? { "Retry-After": retryAfter } : {} },
    );
  };
  return { sent, states, attempts, free: () => (busy = false) };
}

it("keeps a batch queued while the server is busy, then uploads every file in order", async () => {
  const { sent, states, attempts, free } = busyServer("5");
  states["one.pdf"] = { status: "completed", sourceId };
  states["two.pdf"] = states["three.pdf"] = { status: "completed", sourceId: lastSource };
  try {
    await startUpload("one.pdf", "two.pdf", "three.pdf");
    expect(row("one").getByText(waitingText)).toBeVisible();
    expect(row("two").getByText("Waiting")).toBeVisible();
    expect(row("three").getByText("Waiting")).toBeVisible();
    expect(screen.getByText("Document 1 of 3")).toBeVisible();
    expect(warnsOnReload()).toBe(true);
    await advance(4999);
    expect(attempts).toEqual(["one.pdf"]);
    await advance(1);
    expect(attempts).toEqual(["one.pdf", "one.pdf"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Upload failed")).toBeNull();

    click("Continue in background");
    expect(screen.getByRole("button", { name: waitingText })).toBeVisible();
    free();
    await advance(5000);
    await advance(2000);
    expect(screen.getByText("3 documents added. 1 needs a check.")).toBeVisible();
    expect(sent).toEqual(["one.pdf", "two.pdf", "three.pdf"]);
    expect(attempts).toHaveLength(5);
  } finally {
    vi.useRealTimers();
  }
});

it("backs off up to 15 seconds when a busy server names no delay", async () => {
  const { attempts } = busyServer();
  try {
    await startUpload("one.pdf");
    let expected = 1;
    for (const delay of [1000, 2000, 4000, 8000, 15_000, 15_000]) {
      await advance(delay - 1);
      expect(attempts).toHaveLength(expected);
      await advance(1);
      expect(attempts).toHaveLength(++expected);
    }
  } finally {
    vi.useRealTimers();
  }
});

it("cancels at once while waiting for a busy server and can upload again", async () => {
  const { sent, states, attempts, free } = busyServer("5");
  states["one.pdf"] = states["two.pdf"] = { status: "completed", sourceId: lastSource };
  try {
    await startUpload("one.pdf", "two.pdf");
    click("Cancel uploads");
    await advance(0);
    expect(screen.queryByText(waitingText)).toBeNull();
    expect(row("one").getByText("Waiting")).toBeVisible();
    expect(warnsOnReload()).toBe(false);
    await advance(60_000);
    expect(attempts).toEqual(["one.pdf"]);
    expect(cancelRequests()).toEqual([]);
    free();
    click("Upload");
    await advance(2000);
    expect(screen.getByText("2 documents added.")).toBeVisible();
    expect(sent).toEqual(["one.pdf", "two.pdf"]);
  } finally {
    vi.useRealTimers();
  }
});

it("removes the file that is waiting for a busy server and moves on to the next", async () => {
  const { attempts } = busyServer("5");
  try {
    await startUpload("one.pdf", "two.pdf");
    removeButton("two")!.focus();
    await advance(5000);
    removeButton("one")!.focus();
    await advance(5000);
    expect(removeButton("one")).toHaveFocus();
    expect(attempts).toEqual(["one.pdf", "one.pdf", "one.pdf"]);
    click("Remove one");
    await advance(0);
    expect(attempts.at(-1)).toBe("two.pdf");
    expect(row("two").getByText(waitingText)).toBeVisible();
    click("Remove two");
    await advance(0);
    expect(screen.getByRole("button", { name: /Drop files here/ })).toBeVisible();
    await advance(60_000);
    expect(attempts).toHaveLength(4);
  } finally {
    vi.useRealTimers();
  }
});

it("starts a fresh backoff for the next file when the waiting file is removed", async () => {
  const { attempts } = busyServer();
  try {
    await startUpload("one.pdf", "two.pdf");
    await advance(1000);
    await advance(2000);
    await advance(4000);
    expect(attempts).toHaveLength(4);
    click("Remove one");
    await advance(0);
    expect(attempts.slice(4)).toEqual(["two.pdf"]);
    await advance(999);
    expect(attempts).toHaveLength(5);
    await advance(1);
    expect(attempts.slice(4)).toEqual(["two.pdf", "two.pdf"]);
  } finally {
    vi.useRealTimers();
  }
});

/** Leaves the first file's second POST unanswered and removes the file meanwhile. */
async function removeDuringRetry() {
  const server = busyServer("5");
  server.states["two.pdf"] = { status: "completed", sourceId: lastSource };
  await startUpload("one.pdf", "two.pdf");
  const send = upload;
  let respond!: (response: Response) => void;
  let signal: AbortSignal | null | undefined;
  upload = (_, init) => {
    signal = init?.signal;
    upload = send;
    return new Promise<Response>((resolve) => {
      respond = resolve;
    });
  };
  await advance(5000);
  expect(row("one").getByText(waitingText)).toBeVisible();
  removeButton("one")!.focus();
  click("Remove one");
  expect(row("one").getByText("Removing…")).toBeVisible();
  expect(removeButton("one")).toBeNull();
  expect(removeButton("two")).toHaveFocus();
  // An aborted request could still have been accepted, with no job ID to cancel.
  expect(signal?.aborted).toBe(false);
  return {
    ...server,
    respond: (response: Response) => act(async () => respond(response)),
  };
}
const refusal = (code: string, status: number) =>
  Response.json({ error: { code, message: "Refused." } }, { status });

it.each([
  ["busy", "INGESTION_BUSY", 409],
  ["unavailable", "HTTP_ERROR", 503],
])("drops a file removed during its retry when the server answers %s", async (_, code, status) => {
  try {
    const { sent, attempts, free, respond } = await removeDuringRetry();
    free();
    await respond(refusal(code, status));
    await advance(0);
    expect(screen.queryByText("one")).toBeNull();
    await advance(60_000);
    expect(screen.getByText("1 document added.")).toBeVisible();
    expect(sent).toEqual(["two.pdf"]);
    expect(attempts).toEqual(["one.pdf", "two.pdf"]);
    expect(cancelRequests()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels the job when a file removed during its retry was accepted", async () => {
  try {
    const { sent, free, respond } = await removeDuringRetry();
    free();
    const answer = job;
    const requests: string[] = [];
    let outage = true;
    job = (id, method = "GET") => {
      if (id !== jobId) return answer(id, method);
      requests.push(method);
      if (outage) {
        outage = false;
        return new Response(null, { status: 502 });
      }
      return Response.json({ jobId, status: method === "DELETE" ? "cancelling" : "cancelled" });
    };
    await respond(Response.json({ jobId, status: "queued" }, { status: 202 }));
    expect(screen.queryByText("Reading text and structure")).toBeNull();
    await advance(500);
    expect(row("one").getByText("Cancelling")).toBeVisible();
    await advance(500);
    expect(requests).toEqual(["DELETE", "DELETE", "GET"]);
    expect(screen.queryByText("one")).toBeNull();
    await advance(1000);
    expect(screen.getByText("1 document added.")).toBeVisible();
    expect(sent).toEqual(["two.pdf"]);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["refused", "accepted and cancelled"])(
  "uploads a file added again after its removed retry was %s",
  async (outcome) => {
    try {
      const { sent, states, free, respond } = await removeDuringRetry();
      states["two.pdf"] = {};
      free();
      const answer = job;
      job = (id, method) =>
        id === jobId ? Response.json({ jobId, status: "cancelled" }) : answer(id, method);
      await respond(
        outcome === "refused"
          ? refusal("INGESTION_BUSY", 409)
          : Response.json({ jobId, status: "queued" }, { status: 202 }),
      );
      await advance(0);
      expect(screen.queryByText("one")).toBeNull();
      expect(row("two").getByText("Reading text and structure")).toBeVisible();
      const cancels = cancelRequests().length;
      expect(cancels).toBe(outcome === "refused" ? 0 : 1);

      addFiles("one.pdf");
      states["one.pdf"] = states["two.pdf"] = { status: "completed", sourceId: lastSource };
      await advance(1000);
      expect(row("one").getByText("Ready")).toBeVisible();
      expect(screen.getByText("2 documents added.")).toBeVisible();
      expect(sent).toEqual(["two.pdf", "one.pdf"]);
      expect(cancelRequests()).toHaveLength(cancels);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("shows the document if it was saved before its removal reached the server", async () => {
  try {
    const { free, respond } = await removeDuringRetry();
    free();
    const answer = job;
    job = (id, method) =>
      id === jobId ? Response.json({ jobId, status: "completed", sourceId }) : answer(id, method);
    await respond(Response.json({ jobId, status: "queued" }, { status: 202 }));
    await advance(1000);
    expect(row("one").getByText("Needs check")).toBeVisible();
    expect(screen.queryByText("Removing…")).toBeNull();
    expect(screen.getByText("2 documents added. 1 needs a check.")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a removed file visible when its retry ends without an answer", async () => {
  try {
    const { respond } = await removeDuringRetry();
    await respond(new Response("Bad Gateway", { status: 502 }));
    expect(row("one").getByText("Upload failed")).toBeVisible();
    expect(row("one").getByRole("alert")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["failure", "cancellation"])(
  "reuses image consent for busy retries of one file only, not after a %s",
  async (ending) => {
    const posts: [string, string | null, string | null][] = [];
    let reply = () => refusal("INGESTION_BUSY", 409);
    upload = (_, init) => {
      const headers = new Headers(init?.headers);
      posts.push([
        ((init?.body as FormData).get("file") as File).name,
        headers.get(INGESTION_EXTRACTION_MODE_HEADER),
        headers.get(INGESTION_EXTERNAL_VISUAL_CONSENT_HEADER),
      ]);
      return reply();
    };
    const authorized = ["one.pdf", "hybrid", INGESTION_EXTERNAL_VISUAL_CONSENT_VALUE];
    try {
      await startUpload("one.pdf");
      await advance(1000);
      expect(posts).toEqual([authorized, authorized]);
      if (ending === "failure") {
        reply = () => refusal("HTTP_ERROR", 409);
        await advance(2000);
        expect(row("one").getByText("Upload failed")).toBeVisible();
      } else {
        click("Cancel uploads");
        await advance(0);
      }
      const spent = posts.length;
      await advance(60_000);
      expect(posts).toHaveLength(spent);

      // A new submission shows the disclosure and follows the setting as it is now.
      expect(screen.getByText(/Images and text from your documents are sent/)).toBeVisible();
      fireEvent.click(screen.getByRole("checkbox", { name: "Read figures and scanned pages" }));
      click(ending === "failure" ? "Retry uploads" : "Upload");
      await advance(0);
      expect(posts.slice(spent)).toEqual([["one.pdf", null, null]]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["unmount", "account switch"])("stops waiting for a busy server on %s", async (change) => {
  const { attempts } = busyServer("5");
  try {
    await startUpload("one.pdf", "two.pdf");
    if (change === "unmount") cleanup();
    else {
      account = crypto.randomUUID();
      await advance(5000);
      expect(screen.getByRole("dialog", { name: "Upload stopped" })).toBeVisible();
      expect(screen.getByRole("alert")).toHaveTextContent("2 files not uploaded");
    }
    await advance(60_000);
    expect(attempts).toEqual(["one.pdf"]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("still reports a lasting failure after a busy reply and continues the queue", async () => {
  const { states, free } = busyServer("5");
  states["two.pdf"] = { status: "completed", sourceId: lastSource };
  try {
    await startUpload("one.pdf", "two.pdf");
    free();
    const accept = upload;
    upload = (url, init) => {
      const { name } = (init?.body as FormData).get("file") as File;
      if (name === "two.pdf") return accept(url, init);
      return Response.json(
        { error: { code: "HTTP_ERROR", message: "This request conflicts." } },
        { status: 409 },
      );
    };
    await advance(5000);
    await advance(1000);
    expect(row("one").getByText("Upload failed")).toBeVisible();
    expect(row("one").getByRole("alert")).toHaveTextContent("This request conflicts.");
    expect(row("two").getByText("Ready")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry uploads" })).toBeEnabled();
  } finally {
    vi.useRealTimers();
  }
});

const lostJob = () => new Response(null, { status: 404 });
const interrupted = /may have restarted.*may already be saved, so check your library/;

it("clears a job lost to a restart, continues the queue and sends the file again on retry", async () => {
  const { sent, states } = queueUploads();
  const answer = job;
  let jobs = 0;
  job = (id, method) => (jobs++ === 0 ? lostJob() : answer(id, method));
  states["two.pdf"] = { status: "completed", sourceId: lastSource };
  states["one.pdf"] = { status: "completed", sourceId };
  open("/sources?upload=1");
  await choose("one.pdf", "two.pdf");
  click("Upload");
  expect(await row("one").findByText(interrupted)).toBeVisible();
  expect(await row("two").findByText("Ready")).toBeVisible();
  expect(
    screen.getByText("1 document added. 1 may already be saved. Check your library."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retry progress" })).toBeNull();
  click("Retry uploads");
  expect(await row("one").findByText("Needs check")).toBeVisible();
  expect(sent).toEqual(["one.pdf", "two.pdf", "one.pdf"]);
});

it("never attaches a new document with the same name after a restart", async () => {
  const { sent, states } = queueUploads();
  states["notes.pdf"] = { status: "completed", sourceId };
  const answer = job;
  job = () => {
    items = [{ ...source, id: lastSource, title: "From another tab", fileName: "notes.pdf" }];
    return lostJob();
  };
  const receive = vi.fn();
  function Draft() {
    const launch = useUpload();
    const { key } = useLocation();
    useUploadedSources(receive, true);
    return <button onClick={() => launch({ draft: { key } })}>Add sources</button>;
  }
  render(
    <MemoryRouter>
      <UploadProvider>
        <Draft />
        <SourcesPage />
      </UploadProvider>
    </MemoryRouter>,
  );
  click("Add sources");
  await choose("notes.pdf");
  click("Upload");
  click("Continue in background");
  expect(await screen.findByText("1 may already be saved. Check your library.")).toBeVisible();
  expect(await screen.findByRole("button", { name: "From another tab" })).toBeVisible();
  expect(receive).not.toHaveBeenCalled();
  click("Open");
  expect(row("notes").getByText(interrupted)).toBeVisible();
  expect(screen.queryByRole("button", { name: "View source" })).toBeNull();

  job = answer;
  click("Retry uploads");
  click("Continue in background");
  await waitFor(() => expect(receive.mock.calls).toEqual([[sourceId]]));
  expect(sent).toEqual(["notes.pdf", "notes.pdf"]);
});

it("does not claim a job was cancelled when a restart lost it first", async () => {
  queueUploads();
  const answer = job;
  job = (id, method) => (method === "DELETE" ? lostJob() : answer(id, method));
  open("/sources?upload=1");
  await choose("one.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  click("Cancel uploads");
  expect(await screen.findByText(interrupted)).toBeVisible();
  expect(screen.queryByText("Cancelled")).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel this upload" })).toBeNull();
});

it("explains an upload that the server cancelled while shutting down", async () => {
  const { states } = queueUploads();
  states["one.pdf"] = { status: "cancelled" };
  open("/sources?upload=1");
  await choose("one.pdf");
  click("Upload");
  expect(await screen.findByText(/stopped before the document was saved/)).toBeVisible();
});

it("does not blame a shutdown when a cancel worked but its response was lost", async () => {
  const { states } = queueUploads();
  const answer = job;
  job = (id, method) => {
    if (method !== "DELETE") return answer(id, method);
    states["one.pdf"] = { status: "cancelled" };
    throw new TypeError("Failed to fetch");
  };
  open("/sources?upload=1");
  await choose("one.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  click("Cancel uploads");
  fireEvent.click(await screen.findByRole("button", { name: "Retry progress" }));
  expect(await screen.findByText(/stopped before the document was saved/)).toBeVisible();
  expect(screen.queryByText(/shut down/)).toBeNull();
});

it("keeps text typed in Manage courses while the library reloads", async () => {
  courses = [];
  open("/sources");
  await screen.findByText("Teaching notes");
  click("Manage courses");
  fireEvent.change(await screen.findByLabelText("Course code"), { target: { value: "BIO101" } });
  fireEvent.change(screen.getByLabelText("Course title"), { target: { value: "Biology" } });
  const held = holdRequest("/api/v1/courses");
  let finished!: Promise<unknown>;
  act(() => {
    finished = reload();
  });
  await held.reached();
  expect(screen.getByLabelText("Course title")).toHaveValue("Biology");
  courses = [course];
  await held.release();
  await act(async () => {
    await finished;
  });
  expect(await screen.findByRole("button", { name: "Rename " + course.code })).toBeVisible();
  expect(screen.getByLabelText("Course code")).toHaveValue("BIO101");
  expect(screen.getByLabelText("Course title")).toHaveValue("Biology");
});

it("explains unusable text-only scans in the result, table and details and counts them separately", async () => {
  successfulUpload();
  const readiness: SourceReadiness = { state: "unusable", reasons: [needsCheck.reasons[0]!] };
  detailFields = { ...detailFields, readiness };
  items = [{ ...source, readiness }];
  open("/sources?upload=1");
  await choose("scan.pdf");
  fireEvent.click(screen.getByLabelText("Read figures and scanned pages"));
  click("Upload");
  await screen.findByText("1 document added. 1 can't be used.");
  const explanation = "These pages are images. Upload again with image reading on.";
  expect(within(screen.getByRole("dialog")).getByText(explanation)).toBeVisible();
  click("Close");
  expect(await screen.findByText(explanation)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Assign to a course" })).toBeNull();
  click("Teaching notes");
  expect(await within(screen.getByRole("dialog")).findByText(explanation)).toBeVisible();
});

it("checks saved evidence for an older empty scan before recommending image reading", async () => {
  const readiness: SourceReadiness = { state: "unusable", reasons: [needsCheck.reasons[0]!] };
  items = [{ ...source, readiness, segmentCount: 0, unresolvedVisualCount: 1 }];
  const fixture = makeRichHybridSource(sourceId);
  retrieved = {
    ...fixture,
    ingestion: {
      ...fixture.ingestion!,
      unresolvedVisuals: fixture.ingestion!.unresolvedVisuals.map((visual) => ({
        ...visual,
        reasonCode: "VISUAL_PROCESSING_DISABLED",
      })),
    },
  };
  open();
  expect(
    await screen.findByText("These pages are images. Upload again with image reading on."),
  ).toBeVisible();
});

it("binds each POST to the queue owner and stops when the cookie changes during dispatch", async () => {
  const owner = account;
  const posted = vi.fn((_: string, _init?: RequestInit) => {
    account = crypto.randomUUID();
    return new Response(null, { status: 412 });
  });
  upload = posted;
  open("/sources?upload=1");
  await choose("private.pdf", "later.pdf");
  click("Upload");
  await waitFor(() => expect(posted).toHaveBeenCalled());
  expect(new Headers(posted.mock.calls[0]![1]?.headers).get("X-PaperForge-Upload-Owner")).toBe(
    owner,
  );
  await screen.findByRole("dialog", { name: "Upload stopped" });
  expect(screen.getByRole("alert")).toHaveTextContent(
    /signed in to another account.*2 files not uploaded/,
  );
  expect(screen.queryByText(/private|later/)).toBeNull();
  expect(posted).toHaveBeenCalledOnce();
});

it("keeps display and duplicate keys independent of saved and rejected files", async () => {
  successfulUpload();
  open("/sources?upload=1");
  const file = new File(["fixture"], "done.pdf", { lastModified: 1 });
  const rejected = new File(["fixture"], "broken.txt", { lastModified: 1 });
  fireEvent.change(screen.getByLabelText("Documents"), { target: { files: [file, rejected] } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled());
  click("Upload");
  await screen.findByText(/1 document added.*1 couldn't be added/);
  const reads = [file, rejected].map((item) => vi.spyOn(item, "name", "get"));
  await choose("done.pdf", "broken.txt", "more.docx");
  expect(
    within(screen.getByRole("list", { name: "Upload queue" })).getAllByRole("listitem"),
  ).toHaveLength(3);
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

it("follows the selected course by ID and clears its removal warning on a new choice", async () => {
  successfulUpload();
  const urls: string[] = [];
  const send = upload;
  upload = (url, init) => {
    urls.push(url);
    courses =
      urls.length === 1 ? [{ ...course, code: "NEW" }] : [{ ...course, id: crypto.randomUUID() }];
    return send(url, init);
  };
  open("/sources?upload=1&course=CAT+304");
  await screen.findByRole("option", { name: /CAT 304.*Assessment/ });
  await choose("first.pdf", "second.pdf", "third.pdf", "fourth.pdf");
  click("Upload");
  await screen.findByText(/4 documents added/);
  expect(urls.map((url) => url.split("?")[1])).toEqual([
    "courseCode=CAT+304",
    "courseCode=NEW",
    undefined,
    undefined,
  ]);
  expect(screen.getAllByText(/course was removed/i)).toHaveLength(1);
  await choose("fifth.pdf");
  edit("Add to course", course.code);
  expect(screen.queryByText(/course was removed/i)).toBeNull();
  click("Upload");
  await screen.findByText(/5 documents added/);
  expect(urls.at(-1)?.split("?")[1]).toBe("courseCode=CAT+304");
});

it("returns focus to the status trigger then the library after reopening uploads", async () => {
  successfulUpload();
  const finish = holdJobs();
  open();
  const trigger = await screen.findByRole("button", { name: "Upload document" });
  trigger.focus();
  fireEvent.click(trigger);
  await choose("lecture.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  click("Continue in background");
  click("Reading 1 of 1 document");
  click("Continue in background");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Reading 1 of 1 document" })).toHaveFocus(),
  );
  await finish(Response.json({ jobId, status: "completed", sourceId }));
  const reopen = await screen.findByRole("button", { name: "Open" });
  reopen.focus();
  fireEvent.click(reopen);
  click("Close");
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("returns focus to the shell main when the slide editor has no upload button or heading", async () => {
  successfulUpload();
  const finish = holdJobs();
  function OpenSlideEditor() {
    const navigate = useNavigate();
    return <button onClick={() => navigate("/slides/example")}>Edit slides</button>;
  }
  render(
    <MemoryRouter initialEntries={["/sources"]}>
      <UploadProvider>
        <main id="ed-main" tabIndex={-1}>
          <Routes>
            <Route
              path="/sources"
              element={
                <>
                  <SourcesPage />
                  <OpenSlideEditor />
                </>
              }
            />
            <Route path="/slides/example" element={<div>Slide editor</div>} />
          </Routes>
        </main>
      </UploadProvider>
    </MemoryRouter>,
  );
  click("Upload document");
  await choose("lecture.pdf");
  click("Upload");
  await screen.findByText("Reading text and structure");
  click("Continue in background");
  click("Edit slides");
  await finish(Response.json({ jobId, status: "completed", sourceId }));
  click("Open");
  click("Close");
  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});

it("starts a new count when retrying a partial assignment in another course", async () => {
  courses.push({ ...course, id: crypto.randomUUID(), code: "BIO" });
  items[0] = { ...source, courseCode: null };
  const save = assign;
  assign = (ids, code) => save(code === course.code ? [sourceId] : ids, code);
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Assign to a course" }));
  const form = within(screen.getByRole("dialog", { name: "Assign sources to a course" }));
  const select = form.getByLabelText("Course");
  fireEvent.change(select, { target: { value: course.code } });
  click("Assign sources");
  expect(await form.findByRole("alert")).toHaveTextContent("1 assigned");
  fireEvent.change(select, { target: { value: "BIO" } });
  fireEvent.click(form.getByRole("button", { name: /Assign sources|Retry assignment/ }));
  expect(await screen.findByText(/added to BIO/)).toHaveTextContent("1 source added to BIO.");
});

it("reveals remaining sources when a partial assignment shrinks the search list", async () => {
  items = Array.from({ length: 7 }, (_, i) => ({
    ...source,
    id: crypto.randomUUID(),
    title: "Chapter " + i,
    courseCode: null,
  }));
  const save = assign;
  assign = (ids, code) => save(ids.slice(0, 6), code);
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Assign to a course" }));
  edit("Find unassigned sources", "Chapter 0");
  click("Assign sources");
  await screen.findByRole("alert");
  expect(screen.getByRole("checkbox", { name: "Chapter 6" })).toBeChecked();
});

it("clears the no course filter after the last assignment", async () => {
  open("/sources?unassigned=1");
  fireEvent.click(await screen.findByRole("button", { name: "Assign to a course" }));
  click("Assign sources");
  await screen.findByText("1 source added to CAT 304.");
  expect(await screen.findByRole("button", { name: "Seminar slides" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Teaching notes" })).toBeVisible();
});

it.each([
  ["quiz", "quizzes"],
  ["exam", "exams"],
  ["slides", "slides"],
])(
  "opens a fresh %s from a background result and restores the earlier draft on Back",
  async (kind, path) => {
    successfulUpload();
    const finish = holdJobs();
    items[1] = { ...items[1]!, id: lastSource };
    function Navigation() {
      const navigate = useNavigate();
      return (
        <>
          <button onClick={() => navigate("/" + path + "/new?source=" + lastSource)}>
            Compose
          </button>
          <button onClick={() => navigate(-1)}>Previous entry</button>
          <button onClick={() => navigate("/" + path + "/new")}>New draft</button>
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={["/sources?upload=1"]}>
        <Navigation />
        <AppRouter />
      </MemoryRouter>,
    );
    await screen.findByLabelText("Documents");
    await choose("new.pdf");
    click("Upload");
    await screen.findByText("Reading text and structure");
    click("Continue in background");
    click("Compose");
    // The first navigation can include loading the studio module.
    await screen.findByRole("button", { name: "Remove Seminar slides" }, { timeout: 4000 });
    edit("Title", "Previous draft");
    await finish(Response.json({ jobId, status: "completed", sourceId }));
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    fireEvent.click(screen.getByRole("link", { name: "Create " + kind }));
    expect(await screen.findByRole("button", { name: "Remove Teaching notes" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remove Seminar slides" })).toBeNull();
    expect(screen.getByLabelText("Title")).not.toHaveValue("Previous draft");
    click("Previous entry");
    expect(await screen.findByRole("button", { name: "Remove Seminar slides" })).toBeVisible();
    expect(screen.getByLabelText("Title")).toHaveValue("Previous draft");
    click("New draft");
    expect(
      screen.queryByRole("button", { name: /Remove (Teaching notes|Seminar slides)/ }),
    ).toBeNull();
  },
);
