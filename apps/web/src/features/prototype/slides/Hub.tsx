import { StudioHub } from "../ui/StudioHub";
import { SlidesCover } from "./SlideView";
export function SlidesHub() {
  return (
    <StudioHub
      kind="slides"
      cover={(doc, className) => <SlidesCover doc={doc} className={className} />}
    />
  );
}
