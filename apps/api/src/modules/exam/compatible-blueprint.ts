import { ownerKey } from "../../infrastructure/database/ownership.js";
import type { ExamBlueprintExtractionResponse } from "@paperforge/shared";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import {
  BlueprintTooLargeError,
  createCompatibleBlueprintExtractor,
} from "../../services/ai/gemini-blueprint.js";
import { GEMINI_BLUEPRINT_PROMPT_VERSION } from "../../services/ai/gemini-blueprint-prompt.js";
import { GEMINI_BLUEPRINT_SCHEMA_VERSION } from "../../services/ai/gemini-blueprint-response.js";
import {
  StructuredModelError,
  type StructuredModelClient,
} from "../../services/ai/structured-model.js";
import { ServiceError } from "../../services/errors.js";
import { createExamBlueprintExtraction } from "./extract-exam-blueprint.js";
import {
  LiveBlueprintExtractionHttpError as HttpError,
  type LiveBlueprintExtractionController,
} from "./live-blueprint-extraction.js";

interface Entry {
  documentId: string;
  requestId?: string;
  guidance?: string;
  result: ExamBlueprintExtractionResponse;
  createdAtMs: number;
  saving: boolean;
  savedDraftId?: string;
}

// Lecturers see these. The technical reason goes to the server log.
function plainFailure(error: ServiceError, timedOut: boolean) {
  const manual = " or set up sections manually.";
  // The browser treats 408 as an unknown outcome. Nothing was staged, so a timeout is a failure.
  if (timedOut)
    return new HttpError(503, "HTTP_ERROR", "Reading this paper took too long. Try again" + manual);
  if (error instanceof BlueprintTooLargeError)
    return new HttpError(
      422,
      "HTTP_ERROR",
      "This paper is too long for the AI service to read in one go. Try offline extraction, use a shorter copy" +
        manual,
    );
  switch (error.code) {
    case "CANCELLED":
      return new HttpError(408, "HTTP_ERROR", "Reading this paper was cancelled.");
    case "PROVIDER_UNAVAILABLE":
      return new HttpError(
        503,
        "HTTP_ERROR",
        "The AI service is not available right now. Try again later" + manual,
      );
    case "INVALID_OUTPUT":
      return new HttpError(
        422,
        "HTTP_ERROR",
        "Couldn't read this paper's structure. Try again, try offline extraction" + manual,
      );
    default:
      return new HttpError(
        422,
        "HTTP_ERROR",
        "This file can't be used to read a structure. Try another copy of the paper" + manual,
      );
  }
}

export function createCompatibleBlueprintController(
  client: StructuredModelClient,
  sources: InstructionalSourceReader,
  timeoutMs: number,
): LiveBlueprintExtractionController {
  const mode = "openai-compatible";
  const extract = createExamBlueprintExtraction(
    sources,
    createCompatibleBlueprintExtractor(client),
  );
  const staged = new Map<string, Entry>();
  let active: Promise<unknown> | undefined;
  function prune() {
    for (const [id, entry] of staged)
      if (!entry.saving && Date.now() - entry.createdAtMs >= 30 * 60_000) staged.delete(id);
  }
  function lookup(input: { documentId: string; requestId: string; guidance?: string }) {
    prune();
    const entry = Array.from(staged.values()).find(
      (e) => e.requestId === ownerKey(input.requestId.toLowerCase()),
    );
    if (!entry) return;
    if (
      entry.documentId !== input.documentId.toLowerCase() ||
      entry.guidance !== input.guidance?.trim()
    )
      throw new HttpError(
        409,
        "HTTP_ERROR",
        "This request ID was used for a different extraction.",
      );
    return { ...structuredClone(entry.result), recovered: true };
  }
  return {
    mode,
    getCapabilities() {
      return {
        defaultMode: "offline",
        aiAssistEnabled: true,
        aiAssistAvailable: !active,
        modelId: client.modelId,
        requiresExternalDisclosure: true,
        ...(active ? { unavailableCode: "active-operation" as const } : {}),
      };
    },
    recoverStagedExtraction(input) {
      const result = lookup(input);
      if (result) return result;
      if (active) throw new HttpError(409, "HTTP_ERROR", "A blueprint extraction is in progress.");
      throw new HttpError(
        404,
        "HTTP_ERROR",
        "No staged result is available. No new request was sent.",
      );
    },
    async extractWithGemini(input) {
      const documentId = input.documentId.toLowerCase();
      const requestId = input.requestId?.toLowerCase();
      const guidance = input.guidance?.trim();
      const prior = requestId && lookup({ documentId, requestId, guidance });
      if (prior) return prior;
      prune();
      if (active || (staged.size >= 32 && [...staged.values()].every((e) => e.saving)))
        throw new HttpError(409, "HTTP_ERROR", "A blueprint operation is in progress.");
      if (!sources.get(documentId))
        throw new HttpError(404, "HTTP_ERROR", "The selected source could not be found.");
      const deadline = AbortSignal.timeout(timeoutMs);
      const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
      try {
        const pending = extract([{ documentId }], {
          guidance,
          signal,
          allowSupplementalEvidence: true,
        });
        active = pending;
        const candidate = await pending;
        const result: ExamBlueprintExtractionResponse = {
          mode,
          candidate,
          stagedCandidateId: candidate.id,
          provenance: {
            mode,
            modelId: client.modelId,
            promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
            responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
          },
        };
        if (staged.size >= 32)
          for (const [id, entry] of staged) {
            if (!entry.saving) {
              staged.delete(id);
              break;
            }
          }
        staged.set(ownerKey(candidate.id.toLowerCase()), {
          documentId,
          requestId: requestId && ownerKey(requestId),
          guidance,
          result: structuredClone(result),
          createdAtMs: Date.now(),
          saving: false,
        });
        return result;
      } catch (error) {
        if (!(error instanceof ServiceError) || error.code === "INTERNAL_ERROR") throw error;
        console.warn(
          `[api] Past-paper structure extraction failed (${error.code}): ${error.message}`,
        );
        const timedOut =
          (error instanceof StructuredModelError && error.reason === "timeout") ||
          (error.code === "CANCELLED" && deadline.aborted && !input.signal?.aborted);
        throw plainFailure(error, timedOut);
      } finally {
        active = undefined;
      }
    },
    acquireStagedCandidateForSave(id, documentId) {
      prune();
      const entry = staged.get(ownerKey(id.toLowerCase()));
      if (!entry || entry.documentId !== documentId.toLowerCase()) return { status: "not-found" };
      if (entry.savedDraftId) return { status: "already-saved", draftId: entry.savedDraftId };
      if (entry.saving) return { status: "in-progress" };
      entry.saving = true;
      let open = true;
      return {
        status: "acquired",
        staged: {
          candidate: structuredClone(entry.result.candidate),
          sourceDocumentId: entry.documentId,
          extractionMode: mode,
          createdAtMs: entry.createdAtMs,
        },
        release() {
          if (open) entry.saving = false;
          open = false;
        },
        markSaved(draftId) {
          if (open) {
            entry.savedDraftId = draftId;
            entry.saving = false;
          }
          open = false;
        },
      };
    },
    async whenIdle() {
      if (active) await Promise.allSettled([active]);
    },
  };
}
