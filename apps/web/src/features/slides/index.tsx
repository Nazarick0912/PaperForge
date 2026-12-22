import { StudioHub, DocThumb } from "../../components/studio";
import { SlidePreview } from "./SlidePreview";
export { SlidesComposer } from "./Composer";
export { SlidesEditor } from "./Editor";
export function SlidesHub() {
  return (
    <StudioHub
      kind="slides"
      cover={(doc, className) => (
        <DocThumb width={960} height={540} className={className}>
          <SlidePreview
            thumbnail
            theme={doc.themeId ?? "academic-clean"}
            slide={{ id: doc.id, layout: "title", title: doc.title, sourceReferences: [] }}
          />
        </DocThumb>
      )}
    />
  );
}
