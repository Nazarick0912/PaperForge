import { StudioHub } from "../../components/studio";
import { documentCover } from "../../components/studio/documentCover";
export { ExamComposer } from "./Composer";
export { ExamEditor } from "./Editor";

export function ExamHub() {
  return <StudioHub kind="exam" cover={documentCover} />;
}
