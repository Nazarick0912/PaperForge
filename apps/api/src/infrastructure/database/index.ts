import { DatabaseSync } from "node:sqlite";
import { SourceDocumentSchema, type SourceDocument } from "@paperforge/shared";
import { openPrivateStorage, type PrivateFileKey } from "../storage/index.js";
import { migrate } from "./migrations.js";
import {
  createRepositories,
  verifyVisualAssetBytesAgainstDescriptor,
  type OwnedVisualAssetWrite,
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
    );
    const usageLedger = createVisionUsageLedgerRepository(database);
    const persistSourceImport = (
      document: SourceDocument,
      content: Uint8Array,
      checkDeadline: () => void,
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
        repositories.sources.save(parsedDocument, original.key);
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
      /** Backward-compatible alias pointing to `persistSourceImport`. */
      persistPdfImport: persistSourceImport,
      persistPdfImportWithVisualAssets(
        extraction: PersistPdfWithVisualAssetsInput,
        content: Uint8Array,
        checkDeadline: () => void,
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
            repositories.sources.saveWithVisualAssets(document, original.key, mappings);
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
