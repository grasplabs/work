import type { DecisionView } from "@grasp-os/shared/decisions";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { useEffect, useRef, useState } from "react";

import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";

// A workflow's runs and the answers they wait for from the reader, beside
// its canvas, as they go: the newest runs listed that haven't ended are
// followed (`watchRun`), and each time one changes the runs and what waits
// are read again (run-reads.ts), so a run started here shows finished, and
// a decision it raises shows under Waiting for you and on Runs's count,
// with no reload. Pushed, never polled. Once none of them goes on, nothing
// is followed. A run started elsewhere (a trigger) shows once the page is
// read again: core has no telling for a workflow's new runs.

/**
 * How many of its runs it follows at once: core holds a connection to a
 * few (`maxWatches`, 10), and a test of the draft kept in Runs and tests
 * follows up to `maxItemTestItems` (5) of its own beside these.
 */
const mostFollowed = 3;

/** The runs read and the answers waiting, as one read of core has them. */
interface Heard {
  runs: WorkflowResourceRun[];
  decisions: DecisionView[];
}

/** The newest of `runs` still going, at most `mostFollowed`, by ID. */
const goingOf = (runs: readonly WorkflowResourceRun[]): string[] =>
  runs
    .filter(({ endedAt }) => endedAt === null)
    .slice(0, mostFollowed)
    .map(({ id }) => id);

/**
 * `runs` and `decisions` of workflow `workflow`, as the page read them,
 * and as core told they changed since, while any of the newest goes on;
 * what the page reads again takes their place. A follow or a read that
 * failed says why (`failure`), with `retry`.
 */
export const useLiveRuns = (
  workflow: string,
  runs: Loaded<WorkflowResourceRun[]>,
  decisions: DecisionView[]
): {
  runs: Loaded<WorkflowResourceRun[]>;
  decisions: DecisionView[];
  failure: string | undefined;
  retry: () => void;
} => {
  const core = useCore();
  // What was heard since, with the page's read it came after.
  const [heard, setHeard] = useState<
    Heard & { after: Loaded<WorkflowResourceRun[]> }
  >();
  const [failure, setFailure] = useState<string>();
  const after = useRef(runs);
  useEffect(() => {
    after.current = runs;
  });
  const retry = useRef<() => void>(() => {
    // Nothing followed.
  });
  const going = runs.state === "ready" ? goingOf(runs.data).join(" ") : "";
  useEffect(() => {
    if (going === "") {
      return () => {
        // Nothing goes on.
      };
    }
    const watchOf =
      (runId: string): RunWatch =>
      async (session, onTold) =>
        await session.workflowResources.watchRun(workflow, runId, onTold);
    const following = followRunReads(
      core,
      (read: Heard | undefined) =>
        new Map(
          (read === undefined ? going.split(" ") : goingOf(read.runs)).map(
            (runId) => [runId, watchOf(runId)]
          )
        ),
      async (session): Promise<Heard> => {
        const [listed, waiting] = await Promise.all([
          session.workflowResources.runs(workflow),
          session.decisions.waiting(workflow),
        ]);
        return { runs: listed, decisions: waiting };
      },
      (read) => goingOf(read.runs).length === 0,
      (read) => {
        setHeard({ ...read, after: after.current });
        setFailure(undefined);
      },
      setFailure
    );
    retry.current = following.retry;
    return following.stop;
  }, [core, going, workflow]);
  // A read of the page's own since takes the place of what was heard.
  const current = heard?.after === runs ? heard : undefined;
  return {
    runs: current === undefined ? runs : { state: "ready", data: current.runs },
    decisions: current?.decisions ?? decisions,
    failure,
    retry: () => {
      retry.current();
    },
  };
};
