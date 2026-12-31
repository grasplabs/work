import { errorCodeOf } from "@grasp-os/shared/errors";
import { useRef, useState } from "react";

import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";

/** One thing at a time asked of core about a draft, and why it was refused. */
export const useAsk = () => {
  const { busy, run } = useCoreAction();
  const [problem, setProblem] = useState<string>();
  // A second press comes before the button has gone quiet.
  const under = useRef(false);
  const ask = async <T>(
    work: (session: Session) => Promise<T>,
    /** What a refusal means here, by its code, where that says more than the code's own words. */
    here: Readonly<Record<string, string>> = {}
  ): Promise<T | undefined> => {
    if (under.current) {
      return undefined;
    }
    under.current = true;
    setProblem(undefined);
    const answer = await run(work, (reason, error) => {
      setProblem(here[errorCodeOf(error) ?? ""] ?? reason);
    });
    under.current = false;
    return answer;
  };
  return {
    ask,
    busy,
    failed: problem,
    say: setProblem,
    /** Whether something is asked already, for a press that does more than ask. */
    taken: () => under.current,
  };
};
