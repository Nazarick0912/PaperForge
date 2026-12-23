export function PreviewLines({ writing = false }: { writing?: boolean }) {
  const line = "h-1 rounded-full bg-ed-line" + (writing ? " ed-writing" : "");
  return (
    <div className="mt-2 grid gap-1.5" aria-hidden="true">
      <span className={line} />
      <span className={line + " w-2/3"} />
    </div>
  );
}

export function GenerationPreview({
  title,
  rows,
  slides = false,
}: {
  title: string;
  rows: string[];
  slides?: boolean;
}) {
  const paper = "rounded-ed-paper bg-ed-surface p-3 text-xs text-ed-ink shadow-ed-paper";
  const lines = <PreviewLines writing />;
  if (slides)
    return (
      <div className="grid gap-3">
        {rows.slice(0, 3).map((row, i) => (
          <div key={i} className={paper + " aspect-video"}>
            <p className="line-clamp-2 font-semibold wrap-anywhere">{row}</p>
            {lines}
          </div>
        ))}
      </div>
    );
  return (
    <div className={paper + " min-h-52 font-ed-paper"}>
      <p className="line-clamp-2 border-b border-ed-line pb-2 text-sm font-semibold wrap-anywhere">
        {title}
      </p>
      {rows.slice(0, 4).map((row, i) => (
        <div key={i} className="mt-3">
          <p className="line-clamp-2 wrap-anywhere">{row}</p>
          {lines}
        </div>
      ))}
    </div>
  );
}
