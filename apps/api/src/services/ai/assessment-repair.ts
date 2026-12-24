import { ServiceError } from "../errors.js";
import { checkGenerationCancellation } from "./operation.js";

export async function generateAssessmentWithRepair<Answer, Assessment>({
  kind,
  generate,
  convert,
  missedSources,
  signal,
}: {
  kind: "exam" | "quiz" | "blueprint";
  generate: (instruction: string) => Promise<Answer>;
  convert: (answer: Answer) => Assessment;
  missedSources: (assessment: Assessment) => number[];
  signal?: AbortSignal | undefined;
}): Promise<Assessment> {
  async function request(instruction = "") {
    checkGenerationCancellation(signal);
    const answer = await generate(instruction);
    checkGenerationCancellation(signal);
    return answer;
  }

  const answer = await request();
  let first: Assessment;
  try {
    first = convert(answer);
  } catch (error) {
    if (!(error instanceof ServiceError) || error.code !== "INVALID_OUTPUT") throw error;
    const instruction = error.repairInstruction ?? error.message;
    const retry = await request(`\nRevise the full ${kind}. ${instruction}`);
    return convert(retry);
  }

  const missed = missedSources(first);
  if (!missed.length) return first;
  try {
    const retry = convert(
      await request(
        `\nRevise the full ${kind}. You missed sources ${missed.join(", ")}. Meet the per-source targets using supported citations.`,
      ),
    );
    if (missedSources(retry).length < missed.length) return retry;
  } catch (error) {
    checkGenerationCancellation(signal);
    if (error instanceof ServiceError && error.code === "CANCELLED") throw error;
  }
  return first;
}
