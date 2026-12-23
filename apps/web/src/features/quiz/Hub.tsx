import { StudioHub } from "../../components/studio";
import { documentCover } from "../../components/studio/documentCover";
export const hub = "/quizzes";

export function QuizHub() {
  return <StudioHub kind="quiz" cover={documentCover} />;
}
