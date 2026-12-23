import { StudioHub } from "../../components/studio";
import { documentCover } from "../../components/studio/documentCover";
export { SlidesComposer } from "./Composer";
export { SlidesEditor } from "./Editor";
export function SlidesHub() {
  return <StudioHub kind="slides" cover={documentCover} />;
}
