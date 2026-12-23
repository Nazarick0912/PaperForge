import { DocThumb, Metadata, StudioHub } from "../../components/studio";
import { size } from "../../components/studio/documents";

export const hub = "/quizzes";

export function QuizHub() {
  return (
    <StudioHub
      kind="quiz"
      cover={(doc, className) => (
        <DocThumb className={className}>
          <div className="px-16 py-20 text-center font-ed-paper">
            <p className="text-lg font-medium text-ed-quiz">{doc.courseCode || "Quiz"}</p>
            <p className="my-4 text-4xl font-semibold wrap-anywhere">{doc.title}</p>
            <Metadata className="justify-center text-lg" items={size(doc)} />
          </div>
        </DocThumb>
      )}
    />
  );
}
