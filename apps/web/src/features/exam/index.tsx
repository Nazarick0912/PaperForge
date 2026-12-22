import { DocThumb, StudioHub } from "../../components/studio";
export { ExamComposer } from "./Composer";
export { ExamEditor } from "./Editor";

export function ExamHub() {
  return (
    <StudioHub
      kind="exam"
      cover={(doc, className) => (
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
      )}
    />
  );
}
