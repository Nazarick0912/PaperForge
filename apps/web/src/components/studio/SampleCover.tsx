import { PreviewLines } from "./GenerationPreview";
import { DocThumb } from "./Workflow";
import { SlidePreview } from "./SlidePreview";

const samples = {
  exam: "The water cycle test",
  quiz: "The water cycle quiz",
  slides: "The water cycle",
};
export function SampleCover({
  kind,
  title = samples[kind],
  outline = false,
}: {
  kind: keyof typeof samples;
  title?: string;
  outline?: boolean;
}) {
  if (kind === "slides")
    return (
      <DocThumb width={960} height={540}>
        <SlidePreview
          thumbnail
          theme="deep-navy"
          slide={{ id: "sample", layout: "title", title, sourceReferences: [] }}
        />
      </DocThumb>
    );
  if (kind === "quiz")
    return (
      <DocThumb width={320} height={452}>
        <div className="p-7 text-base">
          <p className="border-b-4 border-ed-quiz pb-2 text-sm font-semibold tracking-widest text-ed-quiz uppercase">
            Quick quiz
          </p>
          <p className="mt-4 line-clamp-2 text-2xl font-bold leading-tight wrap-anywhere">
            {title}
          </p>
          <div className="mt-5 font-medium">
            {outline ? (
              <PreviewLines />
            ) : (
              "1. Which process turns water vapour into liquid droplets?"
            )}
          </div>
          <ol className="mt-3 grid gap-1">
            {["Evaporation", "Condensation", "Precipitation", "Infiltration"].map((choice, i) => (
              <li
                key={choice}
                className={
                  "flex items-center gap-3 rounded-ed-control border px-3 py-2 " +
                  (!outline && i === 1
                    ? "border-ed-quiz bg-ed-quiz-soft font-semibold text-ed-quiz"
                    : "border-ed-line")
                }
              >
                <span>{String.fromCharCode(65 + i)}</span>
                {outline ? <span className="h-1 w-2/3 rounded-full bg-ed-line" /> : choice}
                {!outline && i === 1 && <span className="ml-auto">✓</span>}
              </li>
            ))}
          </ol>
        </div>
      </DocThumb>
    );
  return (
    <DocThumb width={320} height={452}>
      <div className="p-7 font-ed-paper text-base leading-tight">
        <div className="flex justify-between border-y py-2 text-sm">
          <span>15 minutes</span>
          <span>10 marks</span>
        </div>
        <p className="my-5 line-clamp-2 text-center text-2xl font-bold leading-tight wrap-anywhere">
          {title}
        </p>
        <p className="font-bold">Section A · Short answers</p>
        {outline ? (
          <div className="mt-5 space-y-5">
            <PreviewLines />
            <PreviewLines />
          </div>
        ) : (
          <>
            <p className="mt-3">
              1. Define evaporation. <span className="float-right">[2]</span>
            </p>
            <p className="mt-3">
              2. Name two forms of precipitation. <span className="float-right">[2]</span>
            </p>
          </>
        )}
        <p className="mt-6 border-t pt-4 font-bold">Section B · Explanation</p>
        {outline ? (
          <PreviewLines />
        ) : (
          <p className="mt-3">
            3. Explain how water from a lake can return as rain.{" "}
            <span className="float-right">[6]</span>
          </p>
        )}
        <div className="mt-7 h-7 border-y border-ed-line" />
      </div>
    </DocThumb>
  );
}
