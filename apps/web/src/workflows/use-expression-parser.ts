import { useEffect, useState } from "react";

import {
  expressionParserLoaded,
  loadExpressionParser,
} from "./expression-reads.ts";

/**
 * The format's expression parser where the page needs it (`wanted`): loaded
 * once, after the page draws, as only changing or publishing the draft does.
 */
export const useExpressionParser = (
  wanted: boolean
): "loading" | "ready" | "failed" => {
  const [state, setState] = useState<"loading" | "ready" | "failed">(() =>
    expressionParserLoaded() ? "ready" : "loading"
  );
  useEffect(() => {
    if (!wanted || state !== "loading") {
      return () => {
        // Nothing loads.
      };
    }
    let mounted = true;
    const load = async (): Promise<void> => {
      let loaded: "ready" | "failed" = "ready";
      try {
        await loadExpressionParser();
      } catch {
        loaded = "failed";
      }
      if (mounted) {
        setState(loaded);
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [wanted, state]);
  return state;
};
