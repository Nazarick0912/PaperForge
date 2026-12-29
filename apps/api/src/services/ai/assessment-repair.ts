import { ServiceError } from "../errors.js";
import { checkGenerationCancellation } from "./operation.js";

type Attempt = "initial" | "repair" | "coverage";

export async function generateAssessmentWithRepair<Answer, Assessment>({
  kind,
  generate,
  convert,
  missedSources,
  signal,
}: {
  kind: "exam" | "quiz" | "quiz batch" | "blueprint";
  generate: (instruction: string, attempt: Attempt) => Promise<Answer>;
  convert: (answer: Answer) => Assessment;
  missedSources: (assessment: Assessment) => number[];
  signal?: AbortSignal | undefined;
}): Promise<Assessment> {
  async function request(attempt: Attempt, instruction = "") {
    checkGenerationCancellation(signal);
    const answer = await generate(instruction, attempt);
    checkGenerationCancellation(signal);
    return answer;
  }

  const answer = await request("initial");
  let first: Assessment;
  try {
    first = convert(answer);
  } catch (error) {
    if (!(error instanceof ServiceError) || error.code !== "INVALID_OUTPUT") throw error;
    const instruction = error.repairInstruction ?? error.message;
    const retry = await request("repair", `\nRevise the full ${kind}. ${instruction}`);
    return convert(retry);
  }

  const missed = missedSources(first);
  if (!missed.length) return first;
  try {
    const retry = convert(
      await request(
        "coverage",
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
