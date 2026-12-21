import type { SourceDocument } from "@paperforge/shared";
import { Badge } from "../ui/Badge";

const statuses = {
  ready: { label: "Successful", variant: "success" },
  partial: { label: "Completed with limitations", variant: "warning" },
  unusable: { label: "Failed", variant: "error" },
} as const;

export function ExtractionStatusBadge({ status }: { status: SourceDocument["status"] }) {
  const { label, variant } = statuses[status];
  return <Badge variant={variant}>{label}</Badge>;
}
