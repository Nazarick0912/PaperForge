import { StudioHub } from "../ui/StudioHub";
import { ExamCover } from "./Cover";
export function ExamHub() {
  return (
    <StudioHub
      kind="exam"
      cover={(doc, className) => <ExamCover doc={doc} className={className} />}
    />
  );
}
