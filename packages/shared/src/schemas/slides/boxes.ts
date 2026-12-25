import { z } from "zod";

const bounds = { left: 0, top: 0, right: 960, bottom: 494 };
const column = { ...bounds, left: 10, top: 12, right: 950, width: 144, height: 36 };
export const boxLimits = {
  title: { ...bounds, width: 144, height: 48 },
  subtitle: { ...bounds, width: 120, height: 30 },
  body: { ...bounds, width: 144, height: 40 },
  leftColumn: column,
  rightColumn: column,
  visual: { ...bounds, width: 120, height: 60 },
  // The tinted panel reaches past the statement on every side.
  statement: { left: 22, top: 14, right: 942, bottom: 480, width: 144, height: 48 },
  explanation: { ...bounds, width: 144, height: 40 },
};
export type SlideBoxRole = keyof typeof boxLimits;

function rectangle(role: SlideBoxRole) {
  const limit = boxLimits[role];
  return z
    .strictObject({
      x: z.number().min(limit.left),
      y: z.number().min(limit.top),
      width: z.number().min(limit.width),
      height: z.number().min(limit.height),
    })
    .refine(
      ({ x, y, width, height }) => x + width <= limit.right && y + height <= limit.bottom,
      "Keep the box and its rule on the slide above the footer",
    )
    .optional();
}

export const SlideBoxesSchema = z
  .strictObject({
    title: rectangle("title"),
    subtitle: rectangle("subtitle"),
    body: rectangle("body"),
    leftColumn: rectangle("leftColumn"),
    rightColumn: rectangle("rightColumn"),
    visual: rectangle("visual"),
    statement: rectangle("statement"),
    explanation: rectangle("explanation"),
  })
  .refine((boxes) => Object.values(boxes).some(Boolean), "Omit unchanged slide boxes");

export type SlideBoxes = z.infer<typeof SlideBoxesSchema>;
