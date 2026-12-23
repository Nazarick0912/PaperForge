import type { DocSummary } from "../../lib/workspace";
import { Metadata } from "./Metadata";
import { SlidePreview } from "./SlidePreview";
import { DocThumb } from "./Workflow";
import { size } from "./documents";

export function documentCover(doc: DocSummary, className: string) {
  if (doc.kind === "exam")
    return (
      <DocThumb className={className} width={320} height={440}>
        <div className="p-8 font-ed-paper text-center wrap-anywhere">
          <div className="border-y py-5 text-sm uppercase tracking-wider">
            {doc.courseCode || "Examination"}
          </div>
          <p className="my-10 text-2xl font-bold">{doc.title}</p>
          <p className="border-t pt-4">
            {doc.questionCount} {doc.questionCount === 1 ? "question" : "questions"} ·{" "}
            {doc.totalMarks} {doc.totalMarks === 1 ? "mark" : "marks"}
          </p>
        </div>
      </DocThumb>
    );
  if (doc.kind === "quiz")
    return (
      <DocThumb className={className}>
        <div className="px-16 py-20 text-center font-ed-paper">
          <p className="text-lg font-medium text-ed-quiz">{doc.courseCode || "Quiz"}</p>
          <p className="my-4 text-4xl font-semibold wrap-anywhere">{doc.title}</p>
          <Metadata className="justify-center text-lg" items={size(doc)} />
        </div>
      </DocThumb>
    );
  return (
    <DocThumb width={960} height={540} className={className}>
      <SlidePreview
        thumbnail
        theme={doc.themeId ?? "academic-clean"}
        slide={{ id: doc.id, layout: "title", title: doc.title, sourceReferences: [] }}
      />
    </DocThumb>
  );
}
