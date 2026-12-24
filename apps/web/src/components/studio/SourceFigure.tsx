import { useEffect, useState } from "react";
import { slideFigures, type SlideFigure, type SourceVisualAsset } from "@paperforge/shared";
import { requestSource, requestVisualPreview } from "../../lib/api/sources";

export function SourceFigure({
  figure,
  natural,
  choice,
}: {
  figure: SlideFigure;
  natural?: boolean;
  choice?: SourceVisualAsset;
}) {
  const {
    assetId,
    altText,
    citation: { documentId, segmentId },
  } = figure;
  const key = [documentId, segmentId, assetId].join("/");
  const [preview, setPreview] = useState<{ key: string; url?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    async function load() {
      // The picker has already resolved the whole source once for its thumbnails.
      let descriptor = choice;
      if (!descriptor) {
        const { source } = await requestSource(documentId, signal);
        if (signal.aborted) return;
        descriptor = slideFigures(source).find(
          ({ asset, citation }) =>
            asset.id.toLowerCase() === assetId.toLowerCase() &&
            citation.segmentId.toLowerCase() === segmentId.toLowerCase(),
        )?.asset;
      }
      if (!descriptor || descriptor.id.toLowerCase() !== assetId.toLowerCase())
        return setPreview({ key });
      const blob = await requestVisualPreview(documentId, descriptor, signal);
      if (signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview({ key, url });
    }
    void load().catch(() => {
      if (!signal.aborted) setPreview({ key });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [assetId, documentId, segmentId, key, choice]);
  if (preview?.key !== key) return <span role="status">{altText}</span>;
  if (!preview.url) return <span role="status">Figure unavailable. {altText}</span>;
  return (
    <img
      className="size-full object-contain"
      src={preview.url}
      onLoad={
        natural
          ? ({ currentTarget: img }) => {
              img.style.maxWidth = (img.naturalWidth * 0.75) / 9.6 + "cqw";
              img.style.maxHeight = (img.naturalHeight * 0.75) / 9.6 + "cqw";
            }
          : undefined
      }
      alt={altText}
      onError={() => setPreview({ key })}
    />
  );
}
