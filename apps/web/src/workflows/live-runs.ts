import type { DecisionPage } from "@grasp-os/shared/decisions";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { useEffect, useRef, useState } from "react";

import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";

// A workflow's runs and the answers they wait for from the reader, beside
// its canvas, as they go: the runs listed that haven't ended are followed
// (`watchRun`), and each time one changes the runs and what waits are read
// again (run-reads.ts), so a run started here shows finished, and a
// decision it raises shows under Waiting for you and on Runs's count, with
// no reload. Pushed, never polled. The runs started on this page come
// first, then the newest, a few at most; once none of them goes on,
// nothing is followed, and a failure said while they were is gone with
// them. A run started elsewhere (a trigger) shows once the page is read
// again: core has no telling for a workflow's new runs.

/**
 * How many of its runs it follows at once: core holds a connection to a
 * few (`maxWatches`, 10), and a test of the draft kept in Runs and tests
 * follows up to `maxItemTestItems` (5) of its own beside these.
 */
const mostFollowed = 3;

/** The runs read and the answers waiting, as one read of core has them. */
interface Heard {
  runs: WorkflowResourceRun[];
  /** The first page of them. */
  decisions: DecisionPage;
}

/**
 * The runs of `runs` still going to follow, by ID, at most
 * `mostFollowed`: those started on this page (`mine`), newest first, then
 * the newest of the others.
 */
const goingOf = (
  runs: readonly WorkflowResourceRun[],
  mine: ReadonlySet<string>
): string[] => {
  const going = runs.filter(({ endedAt }) => endedAt === null);
  return [
    ...going.filter(({ id }) => mine.has(id)),
    ...going.filter(({ id }) => !mine.has(id)),
  ]
    .slice(0, mostFollowed)
    .map(({ id }) => id);
};

/** IDs in a string, one space between each: how an effect keys on a list. */
const idsIn = (key: string): string[] => (key === "" ? [] : key.split(" "));

/**
 * `runs` and `decisions` of workflow `workflow`, as the page read them,
 * and as core told they changed since, while any it follows goes on; what
 * the page reads again takes their place. `started` names a run started
 * on this page, which is followed first. A follow or a read that failed
 * says why (`failure`), with `retry`, while what failed is followed.
 */
export const useLiveRuns = (
  workflow: string,
  runs: Loaded<WorkflowResourceRun[]>,
  decisions: Loaded<DecisionPage>
): {
  runs: Loaded<WorkflowResourceRun[]>;
  decisions: Loaded<DecisionPage>;
  failure: string | undefined;
  retry: () => void;
  started: (runId: string) => void;
} => {
  const core = useCore();
  // What was heard since, as read, with the page's read it came after.
  const [heard, setHeard] = useState<{
    runs: Loaded<WorkflowResourceRun[]>;
    decisions: Loaded<DecisionPage>;
    after: Loaded<WorkflowResourceRun[]>;
  }>();
  const [failure, setFailure] = useState<string>();
  // The runs started on this page, newest first.
  const [mine, setMine] = useState<readonly string[]>([]);
  const after = useRef(runs);
  useEffect(() => {
    after.current = runs;
  });
  const retry = useRef<() => void>(() => {
    // Nothing followed.
  });
  const minesKey = mine.join(" ");
  const going =
    runs.state === "ready" ? goingOf(runs.data, new Set(mine)).join(" ") : "";
  useEffect(() => {
    if (going === "") {
      return () => {
        // Nothing goes on.
      };
    }
    const first = new Set(idsIn(minesKey));
    const watchOf =
      (runId: string): RunWatch =>
      async (session, onTold) =>
        await session.workflowResources.watchRun(workflow, runId, onTold);
    const following = followRunReads(
      core,
      (read: Heard | undefined) =>
        new Map(
          (read === undefined ? idsIn(going) : goingOf(read.runs, first)).map(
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
      (read) => goingOf(read.runs, first).length === 0,
      (read) => {
        setHeard({
          runs: { state: "ready", data: read.runs },
          decisions: { state: "ready", data: read.decisions },
          after: after.current,
        });
        setFailure(undefined);
      },
      setFailure
    );
    retry.current = following.retry;
    return () => {
      following.stop();
      // What failed is no longer followed: neither it nor its Try again stands.
      retry.current = () => {
        // Nothing followed.
      };
      setFailure(undefined);
    };
  }, [core, going, minesKey, workflow]);
  // A read of the page's own since takes the place of what was heard.
  const current = heard?.after === runs ? heard : undefined;
  return {
    runs: current?.runs ?? runs,
    decisions: current?.decisions ?? decisions,
    failure,
    retry: () => {
      retry.current();
    },
    started: (runId) => {
      setMine((before) => [runId, ...before.filter((id) => id !== runId)]);
    },
  };
};
