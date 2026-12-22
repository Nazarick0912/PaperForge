import type { ExamPaper } from "../types";
import { DocThumb } from "../ui";
import { usePagination } from "./Preview";

export function ExamCover({ doc, className }: { doc: ExamPaper; className?: string }) {
  const { ruler, sheets } = usePagination(doc, false);
  return (
    <>
      {ruler}
      <DocThumb className={className}>{sheets[0]}</DocThumb>
    </>
  );
}
