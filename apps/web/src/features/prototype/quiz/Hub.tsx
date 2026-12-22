import { StudioHub } from "../ui/StudioHub";
import { QuizCover } from "./Paper";
export const hub = "/prototype/quizzes";
export function QuizHub() {
  return (
    <StudioHub
      kind="quiz"
      cover={(doc, className) => <QuizCover doc={doc} className={className} />}
    />
  );
}
