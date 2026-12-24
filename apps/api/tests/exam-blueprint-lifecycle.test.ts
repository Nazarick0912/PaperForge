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
  SourceDocumentSchema,
  calculateExamBlueprintMarks,
  computeExamBlueprintFindingContextFingerprint,
  computeExamBlueprintFindingKey,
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
});
