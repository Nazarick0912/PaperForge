import { testAuth } from "./helpers/auth.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ApiErrorResponseSchema,
  ConfirmExamBlueprintResponseSchema,
  ConfirmedExamBlueprintDetailResponseSchema,
  ConfirmedExamBlueprintListResponseSchema,
  EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
  EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintDraftDetailResponseSchema,
  ExamBlueprintDraftListResponseSchema,
  ExamBlueprintCandidateSchema,
  SourceDocumentSchema,
  calculateExamBlueprintMarks,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
  createWorkingDraftFromCandidate,
  type SourceDocument,
} from "@paperforge/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { examples, paper } from "./helpers/exam-structural-sources.js";

function setupLifecycleApp(nodeEnv: "development" | "test" | "production" = "test") {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-blueprint-lifecycle-"));
  const local = openLocalPersistence(root);
  const env = parseEnv({
    NODE_ENV: nodeEnv,
    PAPERFORGE_VISION_MODE: "native-only",
  });
  const app = createApp(env, {
    auth: testAuth(local.repositories),
    exam: {
      sources: local.repositories.sources,
      blueprintLifecycle: local.repositories.examBlueprintLifecycle,
    },
  });
  const host = `${env.HOST}:${env.PORT}`;
  const lifecycleHeaders = {
    host,
    origin: `http://${host}`,
    "content-type": "application/json",
    [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_LIFECYCLE_INTENT_VALUE,
  };
  const readHeaders = { host };

  return {
    root,
    local,
    app,
    host,
    lifecycleHeaders,
    readHeaders,
    cleanup() {
      local.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function saveSource(
  local: ReturnType<typeof openLocalPersistence>,
  template: SourceDocument,
  fileName?: string,
): SourceDocument {
  const doc = SourceDocumentSchema.parse({
    ...structuredClone(template),
    id: randomUUID(),
    ...(fileName !== undefined ? { fileName } : {}),
  });
  testAuth(local.repositories).asOwner(() => local.repositories.sources.save(doc));
  return doc;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PF-06.4A — Exam blueprint persistence, review decisions, and confirmation API", () => {
  it("reviews an absent part mark on save, reopens it when cleared, and confirms without notes", async () => {
    const ctx = setupLifecycleApp();
    try {
      const source = saveSource(
        ctx.local,
        paper([
          "Section A",
          "Answer all questions.",
          "Q1 Compare two shapes",
          "(a) Describe a square [2 marks]",
          "(b) Describe a rectangle",
        ]),
      );
      const base = "/api/v1/exams/blueprint-drafts";
      const created = await ctx.app.request(base, {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({ documentId: source.id }),
      });
      expect(created.status).toBe(201);
      let { draft, eligibility } = ExamBlueprintDraftDetailResponseSchema.parse(
        await created.json(),
      );
      const url = base + "/" + draft.id;
      const workingDraft = { ...draft.workingDraft, title: "Synthetic geometry exam" };
      const group = workingDraft.sections[0]?.items[0];
      const target = group?.kind === "group" ? group.children[1] : undefined;
      if (target?.kind !== "question") throw new Error("Expected the second question part");
      expect(eligibility).toMatchObject({ eligible: false, resolvedBlockingCount: 0 });
      const saveMark = async (rawMarks: string) => {
        target.rawMarks = rawMarks;
        const saved = await ctx.app.request(url, {
          method: "PUT",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({
            expectedRevision: draft.revision,
            workingDraft,
            reviewDecisions: [],
          }),
        });
        expect(saved.status).toBe(200);
        ({ draft, eligibility } = ExamBlueprintDraftDetailResponseSchema.parse(await saved.json()));
      };
      const confirm = () =>
        ctx.app.request(url + "/confirm", {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision: draft.revision }),
        });

      await saveMark("1.25");
      expect(eligibility).toMatchObject({ eligible: true, resolvedBlockingCount: 1 });
      await saveMark("3");
      expect(eligibility).toMatchObject({ eligible: true, resolvedBlockingCount: 1 });
      for (const rawMarks of ["0", ""]) {
        await saveMark(rawMarks);
        expect(eligibility).toMatchObject({ eligible: false, resolvedBlockingCount: 0 });
        expect(eligibility.blockers).toContainEqual(
          expect.objectContaining({ code: "UNRESOLVED_BLOCKING_FINDING", targetId: target.id }),
        );
        expect((await confirm()).status).toBe(422);
      }
      await saveMark("4");
      const confirmed = await confirm();
      expect(confirmed.status).toBe(201);
      expect(
        ConfirmExamBlueprintResponseSchema.parse(await confirmed.json()).confirmation,
      ).toMatchObject({ requiredMarksHundredths: 600, reviewDecisionsSnapshot: [] });
    } finally {
      ctx.cleanup();
    }
  });

  it.each(["group", "section", "paper", "choose", "delete", "split", "stale", "legacy"] as const)(
    "checks a filled mark against the paper and the current review (%s)",
    async (scenario) => {
      const ctx = setupLifecycleApp();
      try {
        const source = saveSource(ctx.local, examples[0]!.source);
        const id = randomUUID();
        const targetId = randomUUID();
        const choose = scenario === "choose";
        const printed = [{ basis: "required", marksHundredths: 500 }];
        const candidate = ExamBlueprintCandidateSchema.parse({
          id,
          title: "Geometry",
          structuralSourceReferences: [{ documentId: source.id }],
          statedTotals:
            scenario === "paper"
              ? [{ basis: "unknown", marksHundredths: 500 }]
              : choose
                ? printed
                : undefined,
          sections: [
            {
              id: randomUUID(),
              title: "Section A",
              answeringPolicy: choose ? { mode: "choose", requiredCount: 1 } : { mode: "all" },
              statedTotals:
                scenario === "section"
                  ? printed
                  : choose
                    ? [{ basis: "offered", marksHundredths: 1000 }]
                    : undefined,
              items: [
                {
                  id: randomUUID(),
                  kind: "group",
                  statedTotals: ["group", "delete", "split", "legacy"].includes(scenario)
                    ? printed
                    : undefined,
                  children: [
                    { id: randomUUID(), kind: "question", marksHundredths: 200 },
                    { id: targetId, kind: "question" },
                  ],
                },
                ...(choose ? [{ id: randomUUID(), kind: "question", marksHundredths: 500 }] : []),
              ],
            },
          ],
          extractionIssues: [
            {
              code: "MISSING_MARKS",
              severity: "blocking",
              targetId,
              message: "No mark is printed.",
              resolution: "enter-mark",
            },
          ],
        });
        const workingDraft = createWorkingDraftFromCandidate(candidate, candidate.title);
        const group = workingDraft.sections[0]!.items[0]!;
        if (group.kind !== "group") throw new Error("Expected group");
        const [a, b] = group.children;
        if (a?.kind !== "question" || b?.kind !== "question") throw new Error("Expected two parts");
        const legacy = scenario === "legacy";
        if (legacy) b.rawMarks = "4";
        testAuth(ctx.local.repositories).asOwner(() =>
          ctx.local.repositories.examBlueprintLifecycle.createDraft({
            id,
            sourceDocumentId: source.id,
            extractionMode: "offline",
            originalCandidate: candidate,
            workingDraft,
            reviewDecisions: legacy
              ? [
                  {
                    findingIndex: 0,
                    findingKey: computeExamBlueprintFindingKey(candidate.extractionIssues[0]!, 0),
                    contextFingerprint: computeExamBlueprintFindingContextFingerprint(
                      workingDraft,
                      targetId,
                    ),
                    note: "Checked total of 6.",
                    status: "resolved",
                    decidedAt: "2026-01-01T00:00:00.000Z",
                  },
                ]
              : [],
            nowIso: "2026-01-01T00:00:00.000Z",
          }),
        );
        const url = "/api/v1/exams/blueprint-drafts/" + id;
        let expectedRevision = 1;
        let savedNotes: {
          findingKey: string;
          contextFingerprint: string;
          status: string;
          note: string;
        }[] = [];
        const note = () => ({
          findingKey: computeExamBlueprintFindingKey(candidate.extractionIssues[0]!, 0),
          contextFingerprint: computeExamBlueprintFindingContextFingerprint(workingDraft, targetId),
          status: "resolved",
          note: "Verified 3 marks",
        });
        const save = async (reviewDecisions: ReturnType<typeof note>[] = []) => {
          const response = await ctx.app.request(url, {
            method: "PUT",
            headers: ctx.lifecycleHeaders,
            body: JSON.stringify({ expectedRevision, workingDraft, reviewDecisions }),
          });
          expect(response.status).toBe(200);
          const saved = ExamBlueprintDraftDetailResponseSchema.parse(await response.json());
          expectedRevision = saved.draft.revision;
          savedNotes = saved.draft.reviewDecisions.map(
            ({ findingKey, contextFingerprint, status, note }) => ({
              findingKey,
              contextFingerprint,
              status,
              note,
            }),
          );
          return saved.eligibility;
        };
        const confirm = () =>
          ctx.app.request(url + "/confirm", {
            method: "POST",
            headers: ctx.lifecycleHeaders,
            body: JSON.stringify({ expectedRevision }),
          });
        if (legacy) {
          const response = await ctx.app.request(url, { headers: ctx.readHeaders });
          const opened = ExamBlueprintDraftDetailResponseSchema.parse(await response.json());
          expect(opened.eligibility.eligible).toBe(true);
          expect(opened.draft.reviewDecisions[0]?.note).toBe("Checked total of 6.");
          expect((await confirm()).status).toBe(201);
          return;
        }
        b.rawMarks = "3";
        expect((await save()).eligible).toBe(true);
        if (scenario === "delete") {
          group.children.pop();
          a.rawMarks = "5";
        } else if (scenario === "split") {
          group.children[1] = {
            kind: "group",
            id: b.id,
            guidance: "",
            children: ["1", "2"].map((rawMarks) => ({ ...b, id: randomUUID(), rawMarks })),
          };
        } else if (scenario === "stale") {
          const prior = note();
          await save([prior]);
          b.rawMarks = "4";
          expect((await save([prior])).outdatedBlockingCount).toBe(1);
          expect((await confirm()).status).toBe(422);
          await save();
          const result = await confirm();
          expect(result.status).toBe(201);
          expect(
            ConfirmExamBlueprintResponseSchema.parse(await result.json()).confirmation
              .reviewDecisionsSnapshot,
          ).toEqual([]);
          return;
        } else {
          b.rawMarks = "4";
          if (choose) {
            const alternative = workingDraft.sections[0]!.items[1]!;
            if (alternative.kind !== "question") throw new Error("Expected alternative");
            alternative.rawMarks = "6";
          }
        }
        const blocked = await save();
        expect(blocked.structuralValid).toBe(true);
        expect(blocked.resolvedBlockingCount).toBe(0);
        expect((await confirm()).status).toBe(422);
        expect((await save([{ ...note(), note: "Checked the revised structure." }])).eligible).toBe(
          true,
        );
        if (["group", "section", "paper"].includes(scenario)) {
          a.rawMarks = "3";
          expect((await save(savedNotes)).outdatedBlockingCount).toBe(1);
          expect((await confirm()).status).toBe(422);
          expect((await save([{ ...note(), note: "Reviewed the new total of 7." }])).eligible).toBe(
            true,
          );
        }
        expect((await confirm()).status).toBe(201);
      } finally {
        ctx.cleanup();
      }
    },
  );
  it("saves a new title with an unsaved paper-wide note, and rejects a note about an older structure", async () => {
    const ctx = setupLifecycleApp();
    try {
      const source = saveSource(ctx.local, examples[0]!.source);
      const id = randomUUID();
      const passage = (segment: number) => ({
        documentId: source.id,
        segmentId: source.segments[segment]!.id,
      });
      const candidate = ExamBlueprintCandidateSchema.parse({
        id,
        title: "Geometry",
        structuralSourceReferences: [{ documentId: source.id }],
        sections: [
          {
            id: randomUUID(),
            title: "Section A",
            answeringPolicy: { mode: "all" },
            items: [{ id: randomUUID(), kind: "question", marksHundredths: 500 }],
          },
        ],
        extractionIssues: [
          {
            code: "UNREADABLE_STRUCTURE",
            severity: "blocking",
            targetId: id,
            message: "Check the scanned pages.",
            sourceReference: passage(0),
            additionalSourceReferences: [passage(1), passage(2)],
          },
        ],
      });
      const [issue] = candidate.extractionIssues;
      const opened = createWorkingDraftFromCandidate(candidate, candidate.title);
      const findingKey = computeExamBlueprintFindingKey(issue!, 0);
      const decision = (contextFingerprint: string, note = "Checked every page.") => ({
        findingKey,
        contextFingerprint,
        note,
        status: "resolved" as const,
      });
      const fingerprint = (draft: typeof opened) =>
        computeExamBlueprintFindingContextFingerprint(draft, id);
      // Notes saved before this release also covered the title.
      const legacy = computeExamBlueprintFindingContextFingerprint(opened, id, undefined, true);
      const now = "2026-01-01T00:00:00.000Z";
      testAuth(ctx.local.repositories).asOwner(() =>
        ctx.local.repositories.examBlueprintLifecycle.createDraft({
          id,
          sourceDocumentId: source.id,
          extractionMode: "offline",
          originalCandidate: candidate,
          workingDraft: opened,
          reviewDecisions: [
            { ...decision(legacy, "Older note."), findingIndex: 0, decidedAt: now },
          ],
          nowIso: now,
        }),
      );
      const url = "/api/v1/exams/blueprint-drafts/" + id;
      const put = (
        expectedRevision: number,
        workingDraft: typeof opened,
        reviewDecisions: ReturnType<typeof decision>[],
      ) =>
        ctx.app.request(url, {
          method: "PUT",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision, workingDraft, reviewDecisions }),
        });
      const read = async (response: Response) => {
        expect(response.status).toBe(200);
        return ExamBlueprintDraftDetailResponseSchema.parse(await response.json());
      };

      const current = await read(await ctx.app.request(url, { headers: ctx.readHeaders }));
      expect(current.eligibility.eligible).toBe(true);
      // Confirming the older draft as it stands records the upgraded note that GET returned.
      const direct = await ctx.app.request(url + "/confirm", {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({ expectedRevision: 1 }),
      });
      expect(direct.status).toBe(201);
      const [recorded] = ConfirmExamBlueprintResponseSchema.parse(await direct.json()).confirmation
        .reviewDecisionsSnapshot;
      expect(recorded!.contextFingerprint).toBe(fingerprint(opened));
      expect(recorded!.contextFingerprint).toBe(
        current.draft.reviewDecisions[0]!.contextFingerprint,
      );
      expect(recorded!.contextFingerprint).not.toBe(legacy);

      const renamed = { ...opened, title: "Solid geometry" };
      const kept = await read(await put(1, renamed, [decision(legacy, "Older note.")]));
      expect(kept.eligibility).toMatchObject({ eligible: true, outdatedBlockingCount: 0 });
      const saved = await read(
        await put(2, { ...renamed, title: "Plane geometry" }, [decision(fingerprint(opened))]),
      );
      expect(saved.eligibility).toMatchObject({ eligible: true, outdatedBlockingCount: 0 });
      expect(saved.draft.workingDraft.title).toBe("Plane geometry");

      const changed = structuredClone(renamed);
      const [question] = changed.sections[0]!.items;
      if (question?.kind !== "question") throw new Error("Expected a question");
      question.rawMarks = "6";
      const elsewhere = { ...structuredClone(changed) };
      elsewhere.sections[0]!.title = "Section Z";
      const refused = await put(3, changed, [decision(fingerprint(elsewhere))]);
      expect(refused.status).toBe(400);
      const { message } = ApiErrorResponseSchema.parse(await refused.json()).error;
      expect(message).toBe(
        "The plan changed after you wrote a review note. Check this finding again, then save: Check the scanned pages.",
      );
      // A changed structure still reopens the saved note.
      const reopened = await read(await put(3, changed, [decision(fingerprint(opened))]));
      expect(reopened.eligibility).toMatchObject({ eligible: false, outdatedBlockingCount: 1 });

      const reviewed = await read(await put(4, changed, [decision(fingerprint(changed))]));
      const confirmed = await ctx.app.request(url + "/confirm", {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({ expectedRevision: reviewed.draft.revision }),
      });
      expect(confirmed.status).toBe(201);
      const { confirmation } = ConfirmExamBlueprintResponseSchema.parse(await confirmed.json());
      expect(confirmation.reviewDecisionsSnapshot[0]).toMatchObject({
        sourceReference: passage(0),
        additionalSourceReferences: [passage(1), passage(2)],
      });
    } finally {
      ctx.cleanup();
    }
  });
  it("requires notes for unclassified missing marks, doubtful marks, rule conflicts and totals, then reopens the saved reviews unchanged", async () => {
    const ctx = setupLifecycleApp();
    try {
      const source = saveSource(ctx.local, examples[0]!.source);
      const id = randomUUID();
      const targetId = randomUUID();
      const sectionId = randomUUID();
      const candidate = ExamBlueprintCandidateSchema.parse({
        id,
        title: "Synthetic geometry exam",
        structuralSourceReferences: [{ documentId: source.id }],
        sections: [
          {
            id: sectionId,
            title: "Section A",
            answeringPolicy: { mode: "all" },
            items: [{ id: targetId, kind: "question" }],
          },
        ],
        extractionIssues: [
          { code: "MISSING_MARKS", targetId, message: "The proposed mark could not be verified." },
          {
            code: "OTHER_EXTRACTION_ISSUE",
            targetId,
            message: "The mark may belong to another question.",
          },
          {
            code: "INVALID_CHOICE_RULE",
            targetId: sectionId,
            message: "The printed rules conflict.",
          },
          { code: "TOTAL_MISMATCH", targetId: id, message: "The stated total disagrees." },
        ].map((issue) => ({ ...issue, severity: "blocking" })),
      });
      const workingDraft = createWorkingDraftFromCandidate(candidate, candidate.title);
      const question = workingDraft.sections[0]?.items[0];
      if (question?.kind !== "question") throw new Error("Expected a question");
      question.rawMarks = "5";
      testAuth(ctx.local.repositories).asOwner(() =>
        ctx.local.repositories.examBlueprintLifecycle.createDraft({
          id,
          sourceDocumentId: source.id,
          extractionMode: "offline",
          originalCandidate: candidate,
          workingDraft,
          reviewDecisions: [],
          nowIso: "2026-01-01T00:00:00.000Z",
        }),
      );

      const url = "/api/v1/exams/blueprint-drafts/" + id;
      const load = async () => {
        const response = await ctx.app.request(url, { headers: ctx.readHeaders });
        expect(response.status).toBe(200);
        return ExamBlueprintDraftDetailResponseSchema.parse(await response.json());
      };
      const opened = await load();
      expect(opened.eligibility).toMatchObject({
        structuralValid: true,
        eligible: false,
        mandatoryBlockingCount: 4,
        resolvedBlockingCount: 0,
      });
      expect(opened.eligibility.blockers.map(({ code }) => code)).toEqual(
        Array(4).fill("UNRESOLVED_BLOCKING_FINDING"),
      );
      const confirm = (expectedRevision: number) =>
        ctx.app.request(url + "/confirm", {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision }),
        });
      expect((await confirm(1)).status).toBe(422);

      const response = await ctx.app.request(url, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 1,
          workingDraft,
          reviewDecisions: candidate.extractionIssues.map((issue, i) => ({
            findingKey: computeExamBlueprintFindingKey(issue, i),
            status: "resolved",
            note: "Checked the printed paper.",
            contextFingerprint: computeExamBlueprintFindingContextFingerprint(
              workingDraft,
              issue.targetId,
            ),
          })),
        }),
      });
      expect(response.status).toBe(200);
      const saved = ExamBlueprintDraftDetailResponseSchema.parse(await response.json());
      const reopened = await load();
      expect(reopened.draft.reviewDecisions).toEqual(saved.draft.reviewDecisions);
      expect(reopened.eligibility).toMatchObject({ eligible: true, resolvedBlockingCount: 4 });
      const confirmed = await confirm(2);
      expect(confirmed.status).toBe(201);
      expect(
        ConfirmExamBlueprintResponseSchema.parse(
          await confirmed.json(),
        ).confirmation.reviewDecisionsSnapshot.map(({ note }) => note),
      ).toEqual(Array(4).fill("Checked the printed paper."));
    } finally {
      ctx.cleanup();
    }
  });

  it("establishes server-owned original candidate on draft creation, rejects client-supplied candidates, and preserves read-only extract route", async () => {
    const ctx = setupLifecycleApp("production");
    try {
      const source = saveSource(ctx.local, examples[0]!.source, "compulsory-clean.pdf");

      // Local-only intent guard enforced on lifecycle mutations
      const missingIntent = await ctx.app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: {
          host: ctx.host,
          origin: `http://${ctx.host}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ documentId: source.id }),
      });
      expect(missingIntent.status).toBe(403);
      expect(missingIntent.headers.get("Cache-Control")).toBe("no-store");

      // Wrong intent (extraction intent cannot mutate lifecycle routes)
      const wrongIntent = await ctx.app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: {
          ...ctx.lifecycleHeaders,
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({ documentId: source.id }),
      });
      expect(wrongIntent.status).toBe(403);

      // Client cannot inject fabricated candidate payloads
      const fabricated = await ctx.app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          documentId: source.id,
          originalCandidate: { id: randomUUID(), sections: [], extractionIssues: [] },
        }),
      });
      expect(fabricated.status).toBe(400);
      expect(ApiErrorResponseSchema.parse(await fabricated.json()).error.code).toBe(
        "VALIDATION_ERROR",
      );

      // Existing read-only extraction route creates zero drafts
      const extractRes = await ctx.app.request("/api/v1/exams/blueprint-candidates/extract", {
        method: "POST",
        headers: {
          ...ctx.lifecycleHeaders,
          [EXAM_INTENT_HEADER]: EXAM_BLUEPRINT_EXTRACT_INTENT_VALUE,
        },
        body: JSON.stringify({ documentId: source.id }),
      });
      expect(extractRes.status).toBe(200);
      expect(ctx.local.repositories.examBlueprintLifecycle.listDrafts()).toHaveLength(0);

      // Server-owned draft creation persists originalCandidate + workingDraft at rev 1
      const createRes = await ctx.app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({ documentId: source.id, mode: "offline" }),
      });
      expect(createRes.status).toBe(201);
      const created = ExamBlueprintDraftDetailResponseSchema.parse(await createRes.json());
      expect(created.draft.revision).toBe(1);
      expect(created.draft.sourceDocumentId.toLowerCase()).toBe(source.id.toLowerCase());
      expect(created.draft.originalCandidate.id).toBe(created.draft.id);
      expect(created.draft.workingDraft.id).toBe(created.draft.id);
      expect(created.confirmations).toHaveLength(0);
      // Without a title in the request, the plan waits for the educator to enter one.
      expect(created.draft.workingDraft.title).toBe("");
      expect(created.eligibility.blockers.map(({ code }) => code)).toContain("MISSING_TITLE");

      // Listed drafts return the created draft summary
      const listRes = await ctx.app.request("/api/v1/exams/blueprint-drafts", {
        headers: ctx.readHeaders,
      });
      expect(listRes.status).toBe(200);
      const listed = ExamBlueprintDraftListResponseSchema.parse(await listRes.json());
      expect(listed.drafts).toHaveLength(1);
      expect(listed.drafts[0]?.id).toBe(created.draft.id);
    } finally {
      ctx.cleanup();
    }
  });

  it("saves incomplete drafts, rejects stale revisions without mutating state, and preserves exact fractional marks through confirmation", async () => {
    const ctx = setupLifecycleApp();
    try {
      const fractionalPaper = saveSource(
        ctx.local,
        paper([
          "Data Structures Midterm\nTotal: 20 marks\nSection A\nAnswer all questions.\nQ1 Explain trees [7.5 marks]\nQ2 Derive recurrence [12.5 marks]",
        ]),
        "fractional-2026.pdf",
      );

      const createRes = await ctx.app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({ documentId: fractionalPaper.id }),
      });
      expect(createRes.status).toBe(201);
      const rev1 = ExamBlueprintDraftDetailResponseSchema.parse(await createRes.json());
      expect(rev1.draft.revision).toBe(1);

      // Save an intentionally incomplete/invalid working draft (missing mark + invalid mark string)
      const incompleteDraft = structuredClone(rev1.draft.workingDraft);
      incompleteDraft.title = "Data Structures Midterm (Edited)";
      const firstItem = incompleteDraft.sections[0]!.items[0]!;
      const secondItem = incompleteDraft.sections[0]!.items[1]!;
      if (firstItem.kind === "question") firstItem.rawMarks = "7.75";
      if (secondItem.kind === "question") secondItem.rawMarks = "-3";

      const saveRev2Res = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 1,
          workingDraft: incompleteDraft,
          reviewDecisions: [],
        }),
      });
      expect(saveRev2Res.status).toBe(200);
      const rev2 = ExamBlueprintDraftDetailResponseSchema.parse(await saveRev2Res.json());
      expect(rev2.draft.revision).toBe(2);
      expect(rev2.eligibility.eligible).toBe(false);
      expect(rev2.eligibility.marksDeterminate).toBe(false);
      expect(rev2.eligibility.blockers.some((b) => b.code === "INVALID_MARKS")).toBe(true);
      // Original candidate remains completely unmodified
      expect(rev2.draft.originalCandidate).toEqual(rev1.draft.originalCandidate);

      // Stale save using expectedRevision 1 fails with 409 and preserves rev 2
      const staleRes = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 1,
          workingDraft: { ...incompleteDraft, title: "Stale Title" },
          reviewDecisions: [],
        }),
      });
      expect(staleRes.status).toBe(409);
      const reloadAfterStale = ExamBlueprintDraftDetailResponseSchema.parse(
        await (
          await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
            headers: ctx.readHeaders,
          })
        ).json(),
      );
      expect(reloadAfterStale.draft.revision).toBe(2);
      expect(reloadAfterStale.draft.workingDraft.title).toBe("Data Structures Midterm (Edited)");

      // Confirmation of invalid draft fails with 422 and preserves working draft
      const badConfirm = await ctx.app.request(
        `/api/v1/exams/blueprint-drafts/${rev1.draft.id}/confirm`,
        {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision: 2 }),
        },
      );
      expect(badConfirm.status).toBe(422);

      // Fix Q2 to exact fractional 12.25 -> total = 7.75 + 12.25 = 20.00 (2000 hundredths)
      const validDraft = structuredClone(rev2.draft.workingDraft);
      const q2 = validDraft.sections[0]!.items[1]!;
      if (q2.kind === "question") q2.rawMarks = "12.25";

      const saveRev3Res = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 2,
          workingDraft: validDraft,
          reviewDecisions: [],
        }),
      });
      expect(saveRev3Res.status).toBe(200);
      const rev3 = ExamBlueprintDraftDetailResponseSchema.parse(await saveRev3Res.json());
      expect(rev3.draft.revision).toBe(3);
      expect(rev3.eligibility.eligible).toBe(true);
      expect(rev3.eligibility.offeredMarksHundredths).toBe(2000);
      expect(rev3.eligibility.requiredMarksHundredths).toBe(2000);

      // Confirm revision 3 atomically
      const confirmRes = await ctx.app.request(
        `/api/v1/exams/blueprint-drafts/${rev1.draft.id}/confirm`,
        {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision: 3 }),
        },
      );
      expect(confirmRes.status).toBe(201);
      const confirmed = ConfirmExamBlueprintResponseSchema.parse(await confirmRes.json());
      expect(confirmed.confirmation.draftRevision).toBe(3);
      expect(confirmed.confirmation.offeredMarksHundredths).toBe(2000);
      expect(confirmed.confirmation.requiredMarksHundredths).toBe(2000);
      expect(confirmed.confirmation.blueprint.id).not.toBe(rev1.draft.id);
      const canonicalMarks = calculateExamBlueprintMarks(confirmed.confirmation.blueprint);
      expect(canonicalMarks.offeredMarksHundredths).toBe(2000);
      expect(canonicalMarks.requiredMarksHundredths).toBe(2000);

      // Canonical blueprint is stored in exam_blueprints and readable via repositories.blueprints
      const storedBlueprint = ctx.local.repositories.blueprints.get(
        confirmed.confirmation.blueprintId,
      );
      expect(storedBlueprint).toEqual(confirmed.confirmation.blueprint);

      // Duplicate confirmation of revision 3 rejected with 409
      const dupConfirm = await ctx.app.request(
        `/api/v1/exams/blueprint-drafts/${rev1.draft.id}/confirm`,
        {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision: 3 }),
        },
      );
      expect(dupConfirm.status).toBe(409);

      // Editing working draft afterward (rev 4) does NOT alter the confirmed snapshot from rev 3
      const postConfirmDraft = structuredClone(rev3.draft.workingDraft);
      postConfirmDraft.title = "Post-confirmation Rev 4 Draft";
      const q1Later = postConfirmDraft.sections[0]!.items[0]!;
      if (q1Later.kind === "question") q1Later.rawMarks = "9.5";

      const saveRev4Res = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 3,
          workingDraft: postConfirmDraft,
          reviewDecisions: [],
        }),
      });
      expect(saveRev4Res.status).toBe(200);

      // Reload confirmed snapshot from HTTP + SQLite -> completely unchanged
      const getConfirmedRes = await ctx.app.request(
        `/api/v1/exams/blueprints/${confirmed.confirmation.blueprintId}`,
        { headers: ctx.readHeaders },
      );
      expect(getConfirmedRes.status).toBe(200);
      const reloadedConfirmed = ConfirmedExamBlueprintDetailResponseSchema.parse(
        await getConfirmedRes.json(),
      );
      expect(reloadedConfirmed.confirmation.blueprint.title).toBe(
        "Data Structures Midterm (Edited)",
      );
      expect(reloadedConfirmed.confirmation.requiredMarksHundredths).toBe(2000);

      const listConfirmedRes = await ctx.app.request("/api/v1/exams/blueprints", {
        headers: ctx.readHeaders,
      });
      expect(listConfirmedRes.status).toBe(200);
      const listedConfirmed = ConfirmedExamBlueprintListResponseSchema.parse(
        await listConfirmedRes.json(),
      );
      expect(listedConfirmed.blueprints).toHaveLength(1);
    } finally {
      ctx.cleanup();
    }
  });

  it("enforces mandatory blocking finding resolution, detects outdated decisions after edits, and never allows acknowledgment to bypass invalid structure", async () => {
    const ctx = setupLifecycleApp();
    try {
      // Paper with blocking issues: invalid negative mark on Q2 + unsupported/missing marks
      const problematicPaper = saveSource(
        ctx.local,
        paper([
          "Operating Systems Exam\nSection A\nAnswer any 1 of 2 questions.\nQ1 Explain scheduling [10 marks]\nQ2 Evaluate deadlock [-5 marks]",
        ]),
        "os-issues.pdf",
      );

      const createRes = await ctx.app.request("/api/v1/exams/blueprint-drafts", {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({ documentId: problematicPaper.id }),
      });
      expect(createRes.status).toBe(201);
      const rev1 = ExamBlueprintDraftDetailResponseSchema.parse(await createRes.json());
      const blockingFindings = rev1.draft.originalCandidate.extractionIssues
        .map((issue, index) => ({
          issue,
          index,
          findingKey: computeExamBlueprintFindingKey(issue, index),
        }))
        .filter((entry) => entry.issue.severity === "blocking");
      expect(blockingFindings.length).toBeGreaterThan(0);

      // Attempt to mark a blocking finding as "acknowledged" -> rejected 400
      const ackAttempt = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 1,
          workingDraft: rev1.draft.workingDraft,
          reviewDecisions: [
            {
              findingKey: blockingFindings[0]!.findingKey,
              status: "acknowledged",
              note: "Acknowledged only",
              contextFingerprint: computeExamBlueprintFindingContextFingerprint(
                rev1.draft.workingDraft,
                blockingFindings[0]!.issue.targetId,
              ),
            },
          ],
        }),
      });
      expect(ackAttempt.status).toBe(400);

      // Even if ALL blocking findings are marked "resolved", invalid/unequal marks still block confirmation!
      const resolvedWhileInvalid = blockingFindings.map(({ issue, findingKey }) => ({
        findingKey,
        status: "resolved" as const,
        note: "Attempted resolution before fixing marks",
        contextFingerprint: computeExamBlueprintFindingContextFingerprint(
          rev1.draft.workingDraft,
          issue.targetId,
        ),
      }));
      const rev2Res = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 1,
          workingDraft: rev1.draft.workingDraft,
          reviewDecisions: resolvedWhileInvalid,
        }),
      });
      expect(rev2Res.status).toBe(200);
      const rev2 = ExamBlueprintDraftDetailResponseSchema.parse(await rev2Res.json());
      expect(rev2.eligibility.structuralValid).toBe(false);
      expect(rev2.eligibility.eligible).toBe(false);

      const confirmInvalidRes = await ctx.app.request(
        `/api/v1/exams/blueprint-drafts/${rev1.draft.id}/confirm`,
        {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision: 2 }),
        },
      );
      expect(confirmInvalidRes.status).toBe(422);

      // Now fix Q2's marks to 10 (making choose-1-of-2 structurally valid with equal 10/10 marks),
      // WITHOUT updating the prior review decisions -> prior decision(s) targeting Q2 / section become OUTDATED!
      const fixedDraft = structuredClone(rev2.draft.workingDraft);
      fixedDraft.title = "Operating Systems Exam";
      fixedDraft.sections[0]!.title = "Section A";
      fixedDraft.sections[0]!.policyMode = "choose";
      fixedDraft.sections[0]!.rawRequiredCount = "1";
      const q2Item = fixedDraft.sections[0]!.items[1]!;
      if (q2Item.kind === "question") q2Item.rawMarks = "10";

      const rev3Res = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 2,
          workingDraft: fixedDraft,
          reviewDecisions: rev2.draft.reviewDecisions.map((d) => ({
            findingKey: d.findingKey,
            status: d.status,
            note: d.note,
            contextFingerprint: d.contextFingerprint,
          })),
        }),
      });
      expect(rev3Res.status).toBe(200);
      const rev3 = ExamBlueprintDraftDetailResponseSchema.parse(await rev3Res.json());
      expect(rev3.eligibility.structuralValid).toBe(true);
      expect(rev3.eligibility.marksDeterminate).toBe(true);
      expect(rev3.eligibility.outdatedBlockingCount).toBeGreaterThan(0);
      expect(rev3.eligibility.eligible).toBe(false);
      expect(rev3.eligibility.blockers.some((b) => b.code === "OUTDATED_FINDING_DECISION")).toBe(
        true,
      );
      const blockerMessages = [...rev1.eligibility.blockers, ...rev3.eligibility.blockers].map(
        (b) => b.message,
      );
      expect(blockerMessages).toContainEqual(expect.stringMatching(/^Resolve this finding: /));
      expect(blockerMessages.join(" ")).not.toMatch(/[A-Z]+_[A-Z]+/);

      // Confirmation fails with 422 while outdated decisions remain un-reverified
      const confirmOutdatedRes = await ctx.app.request(
        `/api/v1/exams/blueprint-drafts/${rev1.draft.id}/confirm`,
        {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision: 3 }),
        },
      );
      expect(confirmOutdatedRes.status).toBe(422);

      // Re-verify all blocking findings against the fixed draft -> now eligible and confirms!
      const reverifiedDecisions = blockingFindings.map(({ issue, findingKey }) => ({
        findingKey,
        status: "resolved" as const,
        note: "Verified Q2 mark corrected from -5 to 10 against source paper",
        contextFingerprint: computeExamBlueprintFindingContextFingerprint(
          fixedDraft,
          issue.targetId,
        ),
      }));
      const rev4Res = await ctx.app.request(`/api/v1/exams/blueprint-drafts/${rev1.draft.id}`, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 3,
          workingDraft: fixedDraft,
          reviewDecisions: reverifiedDecisions,
        }),
      });
      expect(rev4Res.status).toBe(200);
      const rev4 = ExamBlueprintDraftDetailResponseSchema.parse(await rev4Res.json());
      expect(rev4.eligibility.eligible).toBe(true);
      expect(rev4.eligibility.offeredMarksHundredths).toBe(2000);
      expect(rev4.eligibility.requiredMarksHundredths).toBe(1000);

      const confirmFinalRes = await ctx.app.request(
        `/api/v1/exams/blueprint-drafts/${rev1.draft.id}/confirm`,
        {
          method: "POST",
          headers: ctx.lifecycleHeaders,
          body: JSON.stringify({ expectedRevision: 4 }),
        },
      );
      expect(confirmFinalRes.status).toBe(201);
      const finalConfirmed = ConfirmExamBlueprintResponseSchema.parse(await confirmFinalRes.json());
      expect(finalConfirmed.confirmation.reviewDecisionsSnapshot).toHaveLength(
        blockingFindings.length,
      );
      expect(finalConfirmed.confirmation.reviewDecisionsSnapshot[0]?.note).toContain(
        "corrected from -5 to 10",
      );
      // Original candidate findings remain completely intact
      expect(finalConfirmed.confirmation.originalCandidate.extractionIssues).toEqual(
        rev1.draft.originalCandidate.extractionIssues,
      );
    } finally {
      ctx.cleanup();
    }
  });

  it("PF-08.2: accepts checkbox confirmation without a note for ordinary verified findings, requires explanations for active conflicts/overrides, and invalidates confirmations on edit", async () => {
    const ctx = setupLifecycleApp();
    try {
      const source = saveSource(ctx.local, examples[0]!.source);
      const id = randomUUID();
      const secA = randomUUID();
      const q1 = randomUUID();
      const candidate = ExamBlueprintCandidateSchema.parse({
        id,
        title: "PF-08.2 Review Flow Exam",
        structuralSourceReferences: [{ documentId: source.id }],
        statedTotals: [{ marksHundredths: 1000, basis: "required" }],
        sections: [
          {
            id: secA,
            title: "Section A",
            answeringPolicy: { mode: "all" },
            items: [{ id: q1, kind: "question", marksHundredths: 800 }],
          },
        ],
        extractionIssues: [
          {
            code: "UNREADABLE_STRUCTURE",
            severity: "blocking",
            targetId: q1,
            message: "Check scanned wording for Q1.",
          },
          {
            code: "TOTAL_MISMATCH",
            severity: "blocking",
            targetId: id,
            message: "The printed total matches neither offered nor required marks.",
          },
          {
            code: "UNSUPPORTED_OPTIONAL_PATTERN",
            severity: "blocking",
            targetId: secA,
            message: "Review an unsupported optional answering arrangement.",
          },
        ],
      });
      const workingDraft = createWorkingDraftFromCandidate(candidate, candidate.title);
      testAuth(ctx.local.repositories).asOwner(() =>
        ctx.local.repositories.examBlueprintLifecycle.createDraft({
          id,
          sourceDocumentId: source.id,
          extractionMode: "offline",
          originalCandidate: candidate,
          workingDraft,
          reviewDecisions: [],
          nowIso: "2026-06-01T00:00:00.000Z",
        }),
      );
      const url = "/api/v1/exams/blueprint-drafts/" + id;
      const [ordinaryIssue, totalIssue, overrideIssue] = candidate.extractionIssues;
      const ordinaryKey = computeExamBlueprintFindingKey(ordinaryIssue!, 0);
      const totalKey = computeExamBlueprintFindingKey(totalIssue!, 1);
      const overrideKey = computeExamBlueprintFindingKey(overrideIssue!, 2);

      // 1. Ordinary verified finding confirms cleanly with status "resolved" and empty note ""
      const ordinarySave = await ctx.app.request(url, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 1,
          workingDraft,
          reviewDecisions: [
            {
              findingKey: ordinaryKey,
              status: "resolved",
              note: "",
              contextFingerprint: computeExamBlueprintFindingContextFingerprint(workingDraft, q1),
            },
          ],
        }),
      });
      expect(ordinarySave.status).toBe(200);
      const afterOrdinary = ExamBlueprintDraftDetailResponseSchema.parse(await ordinarySave.json());
      expect(afterOrdinary.eligibility).toMatchObject({
        eligible: false,
        mandatoryBlockingCount: 3,
        resolvedBlockingCount: 1,
      });

      // 2. Unresolved TOTAL_MISMATCH (8 marks vs 10 printed) STILL requires >= 3 char explanation
      const emptyTotalAttempt = await ctx.app.request(url, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 2,
          workingDraft,
          reviewDecisions: [
            {
              findingKey: totalKey,
              status: "resolved",
              note: "",
              contextFingerprint: computeExamBlueprintFindingContextFingerprint(workingDraft, id),
            },
          ],
        }),
      });
      expect(emptyTotalAttempt.status).toBe(400);

      // 3. UNSUPPORTED_OPTIONAL_PATTERN (genuine override) STILL requires >= 3 char explanation
      const emptyOverrideAttempt = await ctx.app.request(url, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 2,
          workingDraft,
          reviewDecisions: [
            {
              findingKey: overrideKey,
              status: "resolved",
              note: "",
              contextFingerprint: computeExamBlueprintFindingContextFingerprint(workingDraft, secA),
            },
          ],
        }),
      });
      expect(emptyOverrideAttempt.status).toBe(400);

      // 4. Fixing Q1 marks from 8 -> 10 resolves the printed-total mismatch AND invalidates Q1's earlier checkbox confirmation!
      const fixedDraft = structuredClone(workingDraft);
      const firstQ = fixedDraft.sections[0]!.items[0]!;
      if (firstQ.kind !== "question") throw new Error("Expected question");
      firstQ.rawMarks = "10";

      const staleAfterEdit = await ctx.app.request(url, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 2,
          workingDraft: fixedDraft,
          reviewDecisions: [
            // Keep prior revision's checkbox confirmation for Q1 -> must be marked outdated!
            {
              findingKey: afterOrdinary.draft.reviewDecisions[0]!.findingKey,
              status: afterOrdinary.draft.reviewDecisions[0]!.status,
              note: afterOrdinary.draft.reviewDecisions[0]!.note,
              contextFingerprint: afterOrdinary.draft.reviewDecisions[0]!.contextFingerprint,
            },
          ],
        }),
      });
      expect(staleAfterEdit.status).toBe(200);
      const afterEdit = ExamBlueprintDraftDetailResponseSchema.parse(await staleAfterEdit.json());
      expect(afterEdit.eligibility).toMatchObject({
        eligible: false,
        outdatedBlockingCount: 1,
      });

      // 5. Once Q1 = 10 matches printed total 10, TOTAL_MISMATCH can be confirmed via checkbox (empty note),
      // while UNSUPPORTED_OPTIONAL_PATTERN still uses an explanation note; then confirmation succeeds!
      const readySave = await ctx.app.request(url, {
        method: "PUT",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({
          expectedRevision: 3,
          workingDraft: fixedDraft,
          reviewDecisions: [
            {
              findingKey: ordinaryKey,
              status: "resolved",
              note: "",
              contextFingerprint: computeExamBlueprintFindingContextFingerprint(fixedDraft, q1),
            },
            {
              findingKey: totalKey,
              status: "resolved",
              note: "",
              contextFingerprint: computeExamBlueprintFindingContextFingerprint(fixedDraft, id),
            },
            {
              findingKey: overrideKey,
              status: "resolved",
              note: "Simplified to compulsory for this sitting.",
              contextFingerprint: computeExamBlueprintFindingContextFingerprint(fixedDraft, secA),
            },
          ],
        }),
      });
      expect(readySave.status).toBe(200);
      const readyDetail = ExamBlueprintDraftDetailResponseSchema.parse(await readySave.json());
      expect(readyDetail.eligibility).toMatchObject({
        eligible: true,
        mandatoryBlockingCount: 3,
        resolvedBlockingCount: 3,
        outdatedBlockingCount: 0,
      });

      const confirmed = await ctx.app.request(url + "/confirm", {
        method: "POST",
        headers: ctx.lifecycleHeaders,
        body: JSON.stringify({ expectedRevision: 4 }),
      });
      expect(confirmed.status).toBe(201);
      const snapshot = ConfirmExamBlueprintResponseSchema.parse(await confirmed.json()).confirmation
        .reviewDecisionsSnapshot;
      expect(snapshot.map((entry) => [entry.findingCode, entry.status, entry.note])).toEqual([
        ["UNREADABLE_STRUCTURE", "resolved", ""],
        ["TOTAL_MISMATCH", "resolved", ""],
        ["UNSUPPORTED_OPTIONAL_PATTERN", "resolved", "Simplified to compulsory for this sitting."],
      ]);
    } finally {
      ctx.cleanup();
    }
  });
});
