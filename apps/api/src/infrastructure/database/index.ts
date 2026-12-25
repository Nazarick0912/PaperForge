import { owned } from "./ownership.js";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  SourceDocumentSchema,
  type DocumentMetadataUpdate,
  type SourceDocument,
} from "@paperforge/shared";
import { openPrivateStorage, type PrivateFileKey } from "../storage/index.js";
import { migrate } from "./migrations.js";
import {
  createRepositories,
  verifyVisualAssetBytesAgainstDescriptor,
  type OwnedVisualAssetWrite,
  type SourceUse,
  type SourceVisualAssetMapping,
} from "./repositories.js";
import {
  createUsageLedgerRepository,
  createVisionUsageLedgerRepository,
  EXCEPTIONAL_HALT_OUTCOME_CATEGORIES,
  USAGE_OPERATION_KINDS,
  USAGE_OUTCOME_CATEGORIES,
  USAGE_TRANSPORT_STATES,
  UsageLedgerConflictError,
  UsageLedgerDispatchRefusedError,
  UsageLedgerOwnershipError,
  type ClaimAttemptDispatchInput,
  type ClaimAttemptDispatchRefusalReason,
  type ClaimAttemptDispatchResult,
  type CompleteAttemptTransportInput,
  type EducationalRunAdmissionLimits,
  type EducationalRunOperationKind,
  type MonthlyExpenditurePolicyRecord,
  type ReconcileExceptionalFaultInput,
  type ReconcileLateUnsettledAndCompleteTransportInput,
  type ReconcileLateUnsettledAttemptInput,
  type RecoverAbandonedActiveTransportInput,
  type ReserveBlueprintExtractionUsageAttemptInput,
  type ReserveBlueprintExtractionUsageAttemptResult,
  type ReserveExamUsageAttemptInput,
  type ReserveExamUsageAttemptResult,
  type ReserveUsageAttemptInput,
  type ReserveUsageAttemptResult,
  type SetAuthorizedMonthlyBudgetPolicyInput,
  type SettleAndCompleteAttemptTransportInput,
  type SettleUsageAttemptInput,
  type TransportRecoveryAuditRecord,
  type UnsettledTransportRecoveryAction,
  type UsageAccountingSummary,
  type UsageAdmissionLimits,
  type UsageAttemptAccountingState,
  type UsageAttemptModalityDetails,
  type UsageAttemptRecord,
  type UsageLedgerRepository,
  type UsageOperationKind,
  type UsageOutcomeCategory,
  type UsageTransportState,
  type VisionFaultReconciliationRecord,
  type VisionUsageAttemptRecord,
  type VisionUsageLedgerRepository,
} from "./usage-ledger.js";

export { RecordOwnershipConflictError, runAsOwner, currentOwnerId } from "./ownership.js";
export { AccountGuardError, DuplicateCourseCodeError, DuplicateEmailError } from "./accounts.js";
export { CURRENT_DATABASE_SCHEMA_VERSION } from "./migrations.js";
export {
  AssessmentAlreadyExistsError,
  AssessmentProtectedDeleteError,
  AssessmentProvenanceImmutableError,
  SourceDocumentInUseError,
  verifyVisualAssetBytesAgainstDescriptor,
  type OwnedVisualAssetWrite,
  type SourceDocumentReferenceCounts,
  type SourceVisualAssetMapping,
} from "./repositories.js";
export {
  ConfirmedBlueprintImmutableError,
  ExamBlueprintDraftAlreadyExistsError,
  ExamBlueprintDraftNotFoundError,
  ExamBlueprintDraftRevisionConflictError,
  ExamBlueprintDuplicateConfirmationError,
  SourceDocumentNotFoundError,
  createExamBlueprintLifecycleRepository,
  type ConfirmExamBlueprintDraftAtomicallyInput,
  type ConfirmExamBlueprintDraftTxContext,
  type ConfirmExamBlueprintDraftTxResult,
  type CreateExamBlueprintDraftRecordInput,
  type ExamBlueprintLifecycleRepository,
  type PersistedExamBlueprintConfirmation,
  type PersistedExamBlueprintDraft,
  type UpdateExamBlueprintDraftRecordInput,
} from "./exam-blueprint-lifecycle.js";
export {
  createUsageLedgerRepository,
  createVisionUsageLedgerRepository,
  EXCEPTIONAL_HALT_OUTCOME_CATEGORIES,
  USAGE_OPERATION_KINDS,
  USAGE_OUTCOME_CATEGORIES,
  USAGE_TRANSPORT_STATES,
  UsageLedgerConflictError,
  UsageLedgerDispatchRefusedError,
  UsageLedgerOwnershipError,
  type ClaimAttemptDispatchInput,
  type ClaimAttemptDispatchRefusalReason,
  type ClaimAttemptDispatchResult,
  type CompleteAttemptTransportInput,
  type EducationalRunAdmissionLimits,
  type EducationalRunOperationKind,
  type MonthlyExpenditurePolicyRecord,
  type ReconcileExceptionalFaultInput,
  type ReconcileLateUnsettledAndCompleteTransportInput,
  type ReconcileLateUnsettledAttemptInput,
  type RecoverAbandonedActiveTransportInput,
  type ReserveBlueprintExtractionUsageAttemptInput,
  type ReserveBlueprintExtractionUsageAttemptResult,
  type ReserveExamUsageAttemptInput,
  type ReserveExamUsageAttemptResult,
  type ReserveUsageAttemptInput,
  type ReserveUsageAttemptResult,
  type SetAuthorizedMonthlyBudgetPolicyInput,
  type SettleAndCompleteAttemptTransportInput,
  type SettleUsageAttemptInput,
  type TransportRecoveryAuditRecord,
  type UnsettledTransportRecoveryAction,
  type UsageAccountingSummary,
  type UsageAdmissionLimits,
  type UsageAttemptAccountingState,
  type UsageAttemptModalityDetails,
  type UsageAttemptRecord,
  type UsageLedgerRepository,
  type UsageOperationKind,
  type UsageOutcomeCategory,
  type UsageTransportState,
  type VisionFaultReconciliationRecord,
  type VisionUsageAttemptRecord,
  type VisionUsageLedgerRepository,
};

export interface PersistableVisualAsset {
  readonly assetId: string;
  readonly bytes: Uint8Array;
}

export type SourceDeletionResult =
  | "deleted"
  | "cleanup-incomplete"
  | "missing"
  | "protected"
  | "accounting"
  | {
      readonly kind: "in-use";
      readonly uses: readonly SourceUse[];
      readonly otherRecords: boolean;
      readonly usageRecords: boolean;
    }
  | {
      readonly kind: "unconfirmed-plans";
      readonly titles: readonly string[];
      /** Identifies these exact plans. Repeat the deletion with it to delete them too. */
      readonly confirmation: string;
      /** The caller confirmed a different set of plans. */
      readonly changed: boolean;
    };

export interface PersistPdfWithVisualAssetsInput {
  readonly document: SourceDocument;
  readonly visualAssets: readonly PersistableVisualAsset[];
  readonly cleanupStaging?: () => void;
}

export function openLocalPersistence(repositoryRoot: string, dataDir?: string) {
  const storage = openPrivateStorage(repositoryRoot, dataDir);
  const database = new DatabaseSync(storage.databasePath, { timeout: 5000 });
  try {
    database.exec("PRAGMA foreign_keys = ON");
    migrate(database);
    const repositories = createRepositories(
      database,
      storage.sources.exists,
      storage.sourceVisuals.exists,
      storage.readExactSourceVisual,
      storage,
    );
    const usageLedger = createVisionUsageLedgerRepository(database);
    const otherOriginalKeyOwner = database.prepare(
      "SELECT 1 FROM source_documents WHERE original_file_key = ? AND id != ? LIMIT 1",
    );
    const otherVisualKeyOwner = database.prepare(
      "SELECT 1 FROM source_visual_assets WHERE storage_key = ? AND source_id != ? LIMIT 1",
    );

    function deleteUploadedSource(id: string, confirmedPlans?: string): SourceDeletionResult {
      const removals: (() => boolean)[] = [];
      database.exec("BEGIN IMMEDIATE");
      try {
        const saved = repositories.sources.get(id);
        if (!saved) return "missing";
        if (!saved.originalFileKey) return "protected";

        // Only the source owner's records are named or deleted. Records in other accounts and
        // AI usage ledger links still block.
        const { uses, otherRecords, usageRecords, unconfirmedPlans } =
          repositories.sources.deletionContext(saved.document.id, saved.document.fileName);
        if (uses.length > 0 || otherRecords) {
          return { kind: "in-use", uses, otherRecords, usageRecords };
        }
        if (usageRecords) return "accounting";

        if (otherOriginalKeyOwner.get(saved.originalFileKey, saved.document.id) !== undefined) {
          return "protected";
        }

        // Only remove visual assets that are declared by and exclusively owned by this upload.
        const declaredVisualIds = new Set(
          (saved.document.ingestion?.visualAssets ?? []).map((asset) => asset.id.toLowerCase()),
        );
        const visualAssets = repositories.sources.getVisualAssets(saved.document.id);
        for (const asset of visualAssets) {
          if (
            !declaredVisualIds.has(asset.assetId.toLowerCase()) ||
            otherVisualKeyOwner.get(asset.storageKey, saved.document.id) !== undefined
          ) {
            return "protected";
          }
        }

        if (unconfirmedPlans.length > 0) {
          const confirmation = createHash("sha256")
            .update(
              unconfirmedPlans
                .map((plan) => `${plan.id}:${plan.revision}`)
                .sort()
                .join(),
            )
            .digest("hex");
          if (confirmedPlans !== confirmation) {
            return {
              kind: "unconfirmed-plans",
              titles: unconfirmedPlans.map((plan) => plan.title),
              confirmation,
              changed: confirmedPlans !== undefined,
            };
          }
          repositories.examBlueprintLifecycle.deleteUnconfirmedDrafts(saved.document.id);
        }

        const original = storage.prepareOriginalRemoval(saved.originalFileKey);
        if (original) removals.push(original);
        for (const asset of visualAssets) {
          const remove = storage.prepareVisualRemoval(asset.storageKey);
          if (remove) removals.push(remove);
        }
        database
          .prepare(
            `DELETE FROM source_visual_assets WHERE source_id = ? AND source_id IN (SELECT id FROM source_documents WHERE ${owned})`,
          )
          .run(saved.document.id);
        const result = database
          .prepare(`DELETE FROM source_documents WHERE id = ? AND ${owned}`)
          .run(saved.document.id);
        if (result.changes !== 1) throw new Error("Could not remove the uploaded document.");
        database.exec("COMMIT");
      } finally {
        if (database.isTransaction) database.exec("ROLLBACK");
      }

      // SQLite and the private file store commit independently. A failed database
      // transaction must never remove files still referenced by the library.
      let complete = true;
      for (const remove of removals) {
        try {
          if (!remove()) complete = false;
        } catch {
          complete = false;
        }
      }
      return complete ? "deleted" : "cleanup-incomplete";
    }
    const persistSourceImport = (
      document: SourceDocument,
      content: Uint8Array,
      checkDeadline: () => void,
      metadata?: DocumentMetadataUpdate,
    ): void => {
      const parsedDocument = SourceDocumentSchema.parse(document);
      if ((parsedDocument.ingestion?.visualAssets.length ?? 0) > 0) {
        throw new Error(
          "Sources with visual assets must be persisted through persistPdfImportWithVisualAssets.",
        );
      }
      const original = storage.writeSourceImport(content);
      try {
        checkDeadline();
        repositories.sources.save(parsedDocument, original.key, metadata);
      } catch (error) {
        if (
          !repositories.sources.reconcileFailedImport(
            parsedDocument,
            original.key,
            original.removeIfOwned,
          )
        ) {
          throw error;
        }
      }
    };

    return {
      repositories,
      usageLedger,
      sourceFiles: storage.sources,
      sourceVisualFiles: storage.sourceVisuals,
      readExactSourceVisual: storage.readExactSourceVisual,
      visualStagingRoot: storage.visualStagingRoot,
      resolveVisualStagingRoot: storage.resolveVisualStagingRoot,
      artifacts: storage.artifacts,
      persistSourceImport,
      deleteUploadedSource,
      /** Backward-compatible alias pointing to `persistSourceImport`. */
      persistPdfImport: persistSourceImport,
      persistPdfImportWithVisualAssets(
        extraction: PersistPdfWithVisualAssetsInput,
        content: Uint8Array,
        checkDeadline: () => void,
        metadata?: DocumentMetadataUpdate,
      ): readonly SourceVisualAssetMapping[] {
        try {
          const document = SourceDocumentSchema.parse(extraction.document);
          const descriptors = document.ingestion?.visualAssets ?? [];
          if (extraction.visualAssets.length !== descriptors.length) {
            throw new Error(
              "Validated visual assets do not match the source document descriptors.",
            );
          }

          const descriptorByLowerId = new Map(
            descriptors.map((descriptor) => [descriptor.id.toLowerCase(), descriptor] as const),
          );
          const seenAssetIds = new Set<string>();
          const verifiedAssets: { readonly assetId: string; readonly bytes: Uint8Array }[] = [];

          for (const asset of extraction.visualAssets) {
            const lowerId = asset.assetId.toLowerCase();
            if (seenAssetIds.has(lowerId)) {
              throw new Error("Duplicate validated visual asset ID cannot be persisted.");
            }
            seenAssetIds.add(lowerId);
            const descriptor = descriptorByLowerId.get(lowerId);
            if (descriptor === undefined) {
              throw new Error("Validated visual asset does not match any source descriptor.");
            }
            verifyVisualAssetBytesAgainstDescriptor(asset.bytes, descriptor);
            verifiedAssets.push({ assetId: descriptor.id, bytes: asset.bytes });
          }

          checkDeadline();

          const promotedVisuals: OwnedVisualAssetWrite[] = [];
          let original:
            { readonly key: PrivateFileKey; readonly removeIfOwned: () => void } | undefined;

          try {
            for (const asset of verifiedAssets) {
              checkDeadline();
              const owned = storage.writeSourceVisual(asset.bytes);
              promotedVisuals.push({
                assetId: asset.assetId,
                key: owned.key,
                removeIfOwned: owned.removeIfOwned,
              });
            }
            checkDeadline();
            original = storage.writeSourceImport(content);
          } catch (writeError) {
            if (original !== undefined) {
              try {
                original.removeIfOwned();
              } catch {
                // Best-effort cleanup for unreferenced files never passed to SQLite.
              }
            }
            for (const visual of promotedVisuals) {
              try {
                visual.removeIfOwned();
              } catch {
                // Best-effort cleanup for unreferenced files never passed to SQLite.
              }
            }
            throw writeError;
          }

          const mappings: SourceVisualAssetMapping[] = promotedVisuals.map((item) => ({
            assetId: item.assetId,
            storageKey: item.key,
          }));

          try {
            checkDeadline();
            repositories.sources.saveWithVisualAssets(document, original.key, mappings, metadata);
            return mappings;
          } catch (error) {
            if (
              repositories.sources.reconcileFailedImportWithVisualAssets(
                document,
                original,
                promotedVisuals,
              )
            ) {
              return mappings;
            }
            throw error;
          }
        } finally {
          extraction.cleanupStaging?.();
        }
      },
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
