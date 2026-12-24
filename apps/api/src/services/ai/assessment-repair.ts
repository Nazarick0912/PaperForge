import { ServiceError } from "../errors.js";
import { checkGenerationCancellation } from "./operation.js";
import type { ProviderDispatchBudget } from "./structured-model.js";

export async function generateAssessmentWithRepair<Answer, Assessment>({
  kind,
  generate,
  convert,
  missedSources,
  signal,
}: {
  kind: "exam" | "quiz";
  generate: (instruction: string, dispatchBudget: ProviderDispatchBudget) => Promise<Answer>;
  convert: (answer: Answer, previousError?: ServiceError) => Assessment;
  missedSources: (assessment: Assessment) => number[];
  signal?: AbortSignal | undefined;
}): Promise<Assessment> {
  const dispatchBudget = { remaining: 2 };
  async function request(instruction = "") {
    checkGenerationCancellation(signal);
    const answer = await generate(instruction, dispatchBudget);
    checkGenerationCancellation(signal);
    return answer;
  }

  const answer = await request();
  let first: Assessment;
  try {
    first = convert(answer);
  } catch (error) {
    if (!(error instanceof ServiceError) || error.code !== "INVALID_OUTPUT") throw error;
    if (dispatchBudget.remaining === 0) throw error;
    const instruction = error.repairInstruction ?? error.message;
    const retry = await request(`\nRevise the full ${kind}. ${instruction}`);
    return convert(retry, error);
  }

  const missed = missedSources(first);
  if (!missed.length || dispatchBudget.remaining === 0) return first;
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
