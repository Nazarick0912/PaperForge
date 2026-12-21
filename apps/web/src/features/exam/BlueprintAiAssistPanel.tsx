import {
  EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type SourceDocument,
} from "@paperforge/shared";
import { AlertTriangle, Info, RefreshCw, ShieldAlert, Sparkles } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";

export interface BlueprintAiAssistPanelProps {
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
  readonly onTriggerAiExtract: () => void;
  readonly onRefreshCapabilities: () => void;
}

function formatMyrFromMicroMyr(microMyr: number): string {
  return `RM${(microMyr / 1_000_000).toFixed(2)}`;
}

export function BlueprintAiAssistPanel({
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
  onTriggerAiExtract,
  onRefreshCapabilities,
}: BlueprintAiAssistPanelProps) {
  const isAvailable =
    capabilities?.aiAssistAvailable === true && source.status !== "unusable" && !capabilitiesError;
  const fixedGuidance =
    capabilities?.documentAuthorization?.guidanceMode === "fixed"
      ? (capabilities.documentAuthorization.fixedGuidance ?? "")
      : undefined;
  const canTrigger = isAvailable && acknowledged && !disabled && !loadingCapabilities;
  const modelLabel = capabilities?.modelId ?? "gemini-4-hydrogen";
  const maxTokensLabel = (capabilities?.maxOutputTokens ?? 4_096).toLocaleString("en-US");

  return (
    <section
      aria-label="Opt-in Gemini AI blueprint assistance"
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
              AI-assisted extraction (Gemini · opt-in)
            </h3>
            {capabilities?.aiAssistAvailable ? (
              <Badge variant="primary">Authorized synthetic source</Badge>
            ) : capabilities?.aiAssistEnabled ? (
              <Badge variant="warning">Unavailable for this source</Badge>
            ) : (
              <Badge variant="neutral">Disabled by default</Badge>
            )}
          </div>
          <p className="text-pf-muted">
            Deterministic offline extraction remains the default. Use Gemini only when offline
            parsing is incomplete or you want a second pass on an authorized synthetic paper.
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
                "AI-assisted Gemini blueprint extraction is not currently available."}
            </p>
            {capabilities.remainingMonthlyAllowanceMicroMyr !== undefined && (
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
              <p className="font-semibold">External provider &amp; expenditure disclosure</p>
              <p className="leading-5">
                Extracting with Gemini sends authorized persisted structural evidence from{" "}
                <strong>{source.fileName}</strong> to Google Gemini (<code>{modelLabel}</code>, max{" "}
                {maxTokensLabel} output tokens, single attempt, no automatic retries) and may incur
                expenditure
                {capabilities.conservativeReservationMicroMyr !== undefined
                  ? ` (conservative reservation up to ${formatMyrFromMicroMyr(capabilities.conservativeReservationMicroMyr)}`
                  : ""}
                {capabilities.remainingMonthlyAllowanceMicroMyr !== undefined
                  ? `; ${formatMyrFromMicroMyr(capabilities.remainingMonthlyAllowanceMicroMyr)} remaining this month)`
                  : capabilities.conservativeReservationMicroMyr !== undefined
                    ? ")"
                    : ""}
                . The result opens as an <strong>unsaved, unconfirmed candidate</strong> for your
                review.
              </p>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`ai-guidance-${source.id}`} className="font-medium text-pf-text">
                Optional educator guidance for Gemini
              </label>
              <span className="text-[11px] text-pf-muted tabular-nums">
                {(fixedGuidance ?? guidance).length}/{EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS}
              </span>
            </div>
            {fixedGuidance !== undefined ? (
              <div className="space-y-1">
                <textarea
                  id={`ai-guidance-${source.id}`}
                  value={fixedGuidance}
                  readOnly
                  rows={2}
                  className="w-full rounded-lg border border-pf-border bg-slate-50 px-3 py-2 text-xs text-pf-text"
                />
                <p className="text-[11px] text-pf-muted">
                  This single-use server authorization binds fixed educator guidance.
                </p>
              </div>
            ) : (
              <>
                <textarea
                  id={`ai-guidance-${source.id}`}
                  value={guidance}
                  disabled={disabled}
                  maxLength={EXAM_BLUEPRINT_MAX_GUIDANCE_CHARS}
                  rows={2}
                  placeholder="Optional short structural hint (leave blank if the server authorization binds no custom guidance)…"
                  onChange={(event) => onChangeGuidance(event.target.value)}
                  className="w-full rounded-lg border border-pf-border bg-white px-3 py-2 text-xs text-pf-text placeholder:text-pf-muted focus:border-pf-primary focus:outline-none disabled:bg-slate-50"
                />
                <p className="text-[11px] text-pf-muted">
                  Guidance is checked against the server-side single-use authorization before any
                  external dispatch.
                </p>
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
              I understand that authorized structural evidence from{" "}
              <strong>{source.fileName}</strong> will be transmitted to Google Gemini (
              <code>{modelLabel}</code>) and may incur expenditure.
            </span>
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-pf-muted">
              Manual trigger only · no automatic fallback or paid retries
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canTrigger}
              onClick={onTriggerAiExtract}
            >
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
              Extract with Gemini AI
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
