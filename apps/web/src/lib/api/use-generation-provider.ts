import { useEffect, useState } from "react";
import { getHealth } from "./health";

export type GenerationProvider =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "mock" }
  | { kind: "openai-compatible"; modelId: string };

export const GENERATOR_CHECK_FAILED = "PaperForge could not check which generator is configured.";

export function useGenerationProvider() {
  const [provider, setProvider] = useState<GenerationProvider>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getHealth({ signal: controller.signal }).then(
      ({ data }) => {
        if (!controller.signal.aborted) {
          setProvider(
            data.ai ? { kind: data.ai.provider, modelId: data.ai.modelId } : { kind: "mock" },
          );
        }
      },
      () => {
        if (!controller.signal.aborted) setProvider({ kind: "failed" });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setProvider({ kind: "loading" });
    setAttempt((previous) => previous + 1);
  }

  return { provider, retry };
}
