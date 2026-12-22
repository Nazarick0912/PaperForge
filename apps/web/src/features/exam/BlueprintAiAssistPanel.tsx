import {
  EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type SourceDocument,
} from "@paperforge/shared";
import { AlertTriangle, Info, RefreshCw, ShieldAlert, Sparkles } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { GENERATOR_CHECK_FAILED } from "../../lib/api/use-generation-provider";

export interface BlueprintAiAssistPanelProps {
  readonly compatibleModelId?: string;
  readonly providerPending: boolean;
  readonly providerFailed: boolean;
  readonly onRetryProvider: () => void;
  readonly source: SourceDocument;
  readonly capabilities: ExamBlueprintExtractionCapabilitiesResponse | undefined;
  readonly loadingCapabilities: boolean;
  readonly capabilitiesError: string;
  readonly guidance: string;
  readonly onChangeGuidance: (value: string) => void;
  readonly acknowledged: boolean;
  readonly onChangeAcknowledged: (checked: boolean) => void;
  readonly disabled: boolean;
  readonly suggested?: boolean;
  readonly suggestionReason?: string;
  readonly recoverableAttempt?: {
    readonly sourceFileName: string;
    readonly message: string;
  };
  readonly onTriggerAiExtract: () => void;
  readonly onRecoverStagedResult?: () => void;
  readonly onDismissRecoverableAttempt?: () => void;
  readonly onRefreshCapabilities: () => void;
}

function formatMyrFromMicroMyr(microMyr: number): string {
  return `RM${(microMyr / 1_000_000).toFixed(2)}`;
}

export function BlueprintAiAssistPanel({
  compatibleModelId,
  providerPending,
  providerFailed,
  onRetryProvider,
  source,
  capabilities,
  loadingCapabilities,
  capabilitiesError,
  guidance,
  onChangeGuidance,
  acknowledged,
  onChangeAcknowledged,
  disabled,
  suggested = false,
  suggestionReason,
  recoverableAttempt,
  onTriggerAiExtract,
  onRecoverStagedResult,
  onDismissRecoverableAttempt,
  onRefreshCapabilities,
}: BlueprintAiAssistPanelProps) {
  const compatible = compatibleModelId !== undefined;
  const isAvailable =
    capabilities?.aiAssistAvailable === true && source.status !== "unusable" && !capabilitiesError;
  const usesServerFixedGuidance = capabilities?.documentAuthorization?.guidanceMode === "fixed";
  const canTrigger = isAvailable && acknowledged && !disabled && !loadingCapabilities;
  const modelLabel = compatibleModelId ?? capabilities?.modelId ?? "gemini-4-hydrogen";
  const maxTokensLabel = (capabilities?.maxOutputTokens ?? 4_096).toLocaleString("en-US");

  if (providerPending) return <p role="status">Checking which generator is configured.</p>;
  if (providerFailed)
    return (
      <div className="space-y-2">
        <p role="alert">{GENERATOR_CHECK_FAILED}</p>
        <Button type="button" variant="secondary" onClick={onRetryProvider}>
          Retry generator check
        </Button>
      </div>
    );

  return (
    <section
      aria-label={
        compatible ? "Opt-in AI blueprint assistance" : "Opt-in Gemini AI blueprint assistance"
      }
      className={[
        "space-y-3 rounded-xl border p-4 text-xs",
        suggested ? "border-indigo-300 bg-pf-primary-soft/50" : "border-pf-border bg-pf-surface",
      ].join(" ")}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Sparkles aria-hidden="true" className="h-4 w-4 text-pf-primary" />
            <h3 className="text-sm font-semibold text-pf-text">
              {compatible
                ? `AI-assisted extraction (${modelLabel})`
                : "AI-assisted extraction (Gemini · opt-in)"}
            </h3>
            {capabilities?.aiAssistAvailable ? (
              <Badge variant="primary">
                {compatible ? "Available" : "Authorized synthetic source"}
              </Badge>
            ) : capabilities?.aiAssistEnabled ? (
              <Badge variant="warning">Unavailable for this source</Badge>
            ) : (
              <Badge variant="neutral">Disabled by default</Badge>
            )}
          </div>
          <p className="text-pf-muted">
            {compatible
              ? "Use AI-assisted extraction if you want a second pass on the paper."
              : "Deterministic offline extraction remains the default. Use Gemini only when offline parsing is incomplete or you want a second pass on an authorized synthetic paper."}
          </p>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loadingCapabilities || disabled}
          onClick={onRefreshCapabilities}
        >
          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          Check status
        </Button>
      </div>

      {suggested && suggestionReason && (
        <div className="flex items-start gap-2 rounded-lg border border-indigo-200 bg-white/80 p-2.5 text-pf-text">
          <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pf-primary" />
          <p>{suggestionReason}</p>
        </div>
      )}

      {recoverableAttempt && onRecoverStagedResult && (
        <div className="space-y-2 rounded-lg border border-indigo-300 bg-indigo-50/70 p-3 text-pf-text">
          <div className="flex items-start gap-2">
            <RefreshCw aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-pf-primary" />
            <div className="space-y-1">
              <p className="font-semibold">
                {compatible
                  ? "Recover staged AI result (no new provider request)"
                  : "Recover staged Gemini result (no new provider request)"}
              </p>
              <p className="leading-5 text-pf-muted">
                The previous AI extraction response for{" "}
                <strong>{recoverableAttempt.sourceFileName}</strong> was interrupted (
                {recoverableAttempt.message}). Check whether the server already staged the result{" "}
                {compatible
                  ? "without sending another model request."
                  : "for that exact logical request ID without authorizing a new paid Gemini call."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {onDismissRecoverableAttempt && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={onDismissRecoverableAttempt}
              >
                Dismiss
              </Button>
            )}
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={disabled}
              onClick={onRecoverStagedResult}
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              Recover staged result
            </Button>
          </div>
        </div>
      )}

      {loadingCapabilities && !capabilities && (
        <p className="text-pf-muted">Checking server-side AI extraction availability…</p>
      )}

      {capabilitiesError && (
        <div className="rounded-lg border border-pf-border bg-slate-50 p-2.5 text-pf-muted">
          Could not verify AI extraction availability ({capabilitiesError}). Offline deterministic
          extraction remains available.
        </div>
      )}

      {!capabilitiesError && capabilities && !capabilities.aiAssistAvailable && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-pf-warning-soft/60 p-2.5 text-amber-950">
          <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-pf-warning" />
          <div className="space-y-1">
            <p className="font-medium">
              {capabilities.unavailableMessage ??
                (compatible
                  ? "AI-assisted blueprint extraction is not currently available."
                  : "AI-assisted Gemini blueprint extraction is not currently available.")}
            </p>
            {!compatible && capabilities.remainingMonthlyAllowanceMicroMyr !== undefined && (
              <p className="text-[11px] tabular-nums">
                Remaining monthly allowance:{" "}
                {formatMyrFromMicroMyr(capabilities.remainingMonthlyAllowanceMicroMyr)}
                {capabilities.conservativeReservationMicroMyr !== undefined
                  ? ` · Conservative reservation per attempt: ${formatMyrFromMicroMyr(capabilities.conservativeReservationMicroMyr)}`
                  : ""}
              </p>
            )}
          </div>
        </div>
      )}

      {!capabilitiesError && capabilities && isAvailable && (
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-pf-warning-soft/70 p-3 text-amber-950">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-pf-warning" />
            <div className="space-y-1">
              {compatible ? (
                <>
                  <p className="font-semibold">AI server disclosure</p>
                  <p className="leading-5">
                    PaperForge sends structural evidence from <strong>{source.fileName}</strong> and
                    any guidance to your configured AI server (<code>{modelLabel}</code>). Review
                    the unsaved candidate before saving it.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-semibold">External provider &amp; expenditure disclosure</p>
                  <p className="leading-5">
                    Extracting with Gemini sends authorized persisted structural evidence from{" "}
                    <strong>{source.fileName}</strong>
                    {usesServerFixedGuidance
                      ? " along with server-configured operator guidance"
                      : ""}{" "}
                    to Google Gemini (<code>{modelLabel}</code>, max {maxTokensLabel} output tokens,
                    single attempt, no automatic retries) and may incur expenditure
                    {capabilities.conservativeReservationMicroMyr !== undefined
                      ? ` (conservative reservation up to ${formatMyrFromMicroMyr(capabilities.conservativeReservationMicroMyr)}`
                      : ""}
                    {capabilities.remainingMonthlyAllowanceMicroMyr !== undefined
                      ? `; ${formatMyrFromMicroMyr(capabilities.remainingMonthlyAllowanceMicroMyr)} remaining this month)`
                      : capabilities.conservativeReservationMicroMyr !== undefined
                        ? ")"
                        : ""}
                    . The result opens as an <strong>unsaved, unconfirmed candidate</strong> for
                    your review.
                  </p>
                </>
              )}
            </div>
          </div>

          <div className="space-y-1">
            {usesServerFixedGuidance ? (
              <div className="rounded-lg border border-pf-border bg-slate-50 px-3 py-2 text-xs text-pf-text">
                <p className="font-medium">Operator-configured guidance is bound on the server</p>
                <p className="mt-0.5 text-[11px] leading-4 text-pf-muted">
                  This single-use authorization applies server-configured operator guidance
                  automatically. Browser-supplied guidance overrides are disabled.
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={`ai-guidance-${source.id}`} className="font-medium text-pf-text">
                    {compatible
                      ? "Optional educator guidance"
                      : "Optional educator guidance for Gemini"}
                  </label>
                  <span className="text-[11px] text-pf-muted tabular-nums">
                    {guidance.length}/{EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS}
                  </span>
                </div>
                <textarea
                  id={`ai-guidance-${source.id}`}
                  value={guidance}
                  disabled={disabled}
                  maxLength={EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS}
                  rows={2}
                  placeholder={
                    compatible
                      ? "Optional short structural hint"
                      : "Optional short structural hint (leave blank if the server authorization binds no custom guidance)…"
                  }
                  onChange={(event) => onChangeGuidance(event.target.value)}
                  className="w-full rounded-lg border border-pf-border bg-white px-3 py-2 text-xs text-pf-text placeholder:text-pf-muted focus:border-pf-primary focus:outline-none disabled:bg-slate-50"
                />
                {!compatible && (
                  <p className="text-[11px] text-pf-muted">
                    Guidance is checked against the server-side single-use authorization before any
                    external dispatch.
                  </p>
                )}
              </>
            )}
          </div>

          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-pf-border bg-white p-2.5 text-pf-text">
            <input
              type="checkbox"
              checked={acknowledged}
              disabled={disabled}
              onChange={(event) => onChangeAcknowledged(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-pf-border text-pf-primary focus:ring-pf-primary"
            />
            <span className="leading-5">
              {compatible ? (
                <>
                  I understand that PaperForge will send source evidence and guidance to my
                  configured AI server (<code>{modelLabel}</code>).
                </>
              ) : (
                <>
                  I understand that authorized structural evidence from{" "}
                  <strong>{source.fileName}</strong> will be transmitted to Google Gemini (
                  <code>{modelLabel}</code>) and may incur expenditure.
                </>
              )}
            </span>
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-pf-muted">
              {compatible
                ? "PaperForge does not retry automatically."
                : "Manual trigger only · no automatic fallback or paid retries"}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canTrigger}
              onClick={onTriggerAiExtract}
            >
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
              {compatible ? "Extract with AI" : "Extract with Gemini AI"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
