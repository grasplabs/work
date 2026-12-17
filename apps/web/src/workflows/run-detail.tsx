import type { WorkflowRunTrace } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { isTransient } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { codeText, failureText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { personOf } from "./activity-words.ts";
import type { Names } from "./activity-words.ts";
import { Code } from "./code.tsx";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";
import { runStatusLabels, runToneOf } from "./run-status.ts";
import type { AnyRunStatus } from "./run-status.ts";

// What a run of an independent workflow shows wherever it is shown (its
// page, run-page.tsx; a test's rows): its status as a Badge, the kept
// values it started without, what it returned or why it failed as far as
// the reader may see it (only the person it acted for and the
// organization's admins see that: it can hold what the run read for
// them), who started it, and the run read again each time it changed
// (run-reads.ts), with the stop its builders may give it.

const styles = stylex.create({
  // What stands in a section's card, in its rows' inset.
  card: {
    display: "grid",
    rowGap: space["2"],
    paddingBlock: space["3"],
    paddingInline: space.sidePanelPadding,
    minWidth: 0,
  },
  // Why a read failed, with the press that reads again under it.
  readFailed: {
    display: "grid",
    justifyItems: "start",
    rowGap: space["2"],
  },
});

/** Whether `run` has ended: nothing about it changes after. */
const ended = (run: WorkflowResourceRun): boolean => run.endedAt !== null;

/**
 * Why the run's last read failed, and, where reading again may help, a
 * press that reads it again, as a chat that didn't load is tried again:
 * what shows is what was read before, and this says so. Nothing when the
 * last read came back.
 */
export const RunReadFailed = ({
  failure,
  retry,
}: {
  failure: string | undefined;
  /** Reads again: none where reading again can't help. */
  retry?: () => void;
}) => {
  const { t } = useLingui();
  return failure === undefined ? null : (
    <div {...stylex.props(styles.readFailed)}>
      <ErrorText>{failure}</ErrorText>
      {retry === undefined ? null : (
        <Button onClick={retry} size="sm" variant="outline">
          <Icon icon={RefreshCwIcon} />
          {t`Try again`}
        </Button>
      )}
    </div>
  );
};

/** A run's status, in words, as a Badge. */
export const RunStatusBadge = ({ status }: { status: AnyRunStatus }) => {
  const { t } = useLingui();
  return (
    <Badge size="sm" variant={runToneOf(status)}>
      {t(runStatusLabels[status])}
    </Badge>
  );
};

/**
 * How many kept values a run started without, if any: core withheld them
 * as the runs that kept them read something no longer there to read, and
 * the run read them as unset (core's workflow-state.ts).
 */
export const StartedWithout = ({ run }: { run: WorkflowResourceRun }) => {
  const { t } = useLingui();
  const count = run.stateWithheld;
  if (count === undefined) {
    return null;
  }
  return (
    <div {...stylex.props(styles.card)}>
      <Text color="muted" size="sm">
        {t`${plural(count, {
          one: "This run started without # kept value: it came from something that has since been removed.",
          other:
            "This run started without # kept values: they came from something that has since been removed.",
        })}`}
      </Text>
    </div>
  );
};

/**
 * What an ended run returned, or why it failed, as far as the reader may
 * see: its section's card in the panel, or, where core kept it from them,
 * who sees it.
 */
export const RunResultView = ({
  run,
  seesResult,
  builder = false,
}: {
  run: WorkflowResourceRun;
  seesResult: boolean;
  /** Whether the reader builds the workflow: they may see a failure's code, folded away. */
  builder?: boolean;
}) => {
  const { t } = useLingui();
  if (!ended(run)) {
    return null;
  }
  if (run.resultWithheld) {
    return (
      <Text color="muted" size="sm">
        {run.resultWithheld === "unchecked"
          ? t`Grasp couldn't check your access to this result. Reload the page in a moment.`
          : t`You need access to all of this workflow's sources to see the result or error.`}
      </Text>
    );
  }
  if (run.error !== undefined) {
    return (
      <div {...stylex.props(styles.card)}>
        <Text size="sm">{codeText(run.error.code, run.error.message)}</Text>
        {builder && run.error.code !== null ? (
          <Collapsible>
            <CollapsibleTrigger>
              {t({
                message: "Details",
                context: "a failed run's error code, folded away",
              })}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Text color="muted" size="xs">
                <code>{run.error.code}</code>
              </Text>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    );
  }
  if (run.result !== undefined) {
    return <Code code={JSON.stringify(run.result, null, 2)} language="json" />;
  }
  // Core keeps the result from whoever may not see it, and says nothing
  // of one that is gone (a run cancelled, or kept past its retention).
  return seesResult ? null : (
    <Text color="muted" size="sm">
      {t`Only the person it ran for and the organization's admins see what it returned or why it failed.`}
    </Text>
  );
};

/** A run's steps as its page shows them. */
interface ShownSteps {
  trace?: WorkflowRunTrace;
  /** Why its steps' last read failed. */
  failure?: string;
  /** Whether that failure may pass, so reading again may help. */
  passing?: boolean;
}

/**
 * Run `opened`, read again each time it changed until it ended; whether
 * the reader builds the workflow, and so may stop it; and the stop. While
 * the page shows its steps (`steps`) to a builder, what it did step by
 * step (`trace`) is read as they open and after each read of the run, as
 * a read of its own, one at a time: a steps read that fails never fails
 * the run's, and says why in their place (`stepsFailure`). A failure that
 * may pass keeps what was read before, with `retrySteps`; one that won't
 * (a refusal) shows alone, what was read before gone with it.
 */
export const useFollowedRun = (
  workflow: string,
  opened: WorkflowResourceRun,
  { steps = false }: { steps?: boolean } = {}
) => {
  const core = useCore();
  const [run, setRun] = useState(opened);
  const [failure, setFailure] = useState<string>();
  const [shownSteps, setShownSteps] = useState<ShownSteps>({});
  const retry = useRef<() => void>(() => {
    // Nothing read yet.
  });
  const readSteps = useRef<() => void>(() => {
    // Not shown.
  });

  // Only its builders may stop a run, or read its steps: the reader's
  // role, as core says it.
  const [builder, setBuilder] = useState(false);
  const withSteps = steps && builder;
  useEffect(() => {
    // Closed, or not theirs to see: nothing is read.
    let stopped = !withSteps;
    // One read at a time; what asks while one is on its way reads once
    // more after it, as `followRunReads` reads the run.
    let reading = false;
    let again = false;
    const readNow = (): void => {
      if (stopped) {
        return;
      }
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      again = false;
      void (async () => {
        let next: ShownSteps;
        try {
          next = {
            trace: await core.withSession(
              async (session) =>
                await session.workflowResources.runTrace(workflow, opened.id),
              undefined,
              { repeatable: true }
            ),
          };
        } catch (error) {
          next = { failure: failureText(error), passing: isTransient(error) };
        }
        reading = false;
        if (stopped) {
          return;
        }
        setShownSteps((last) =>
          next.passing === true ? { ...next, trace: last.trace } : next
        );
        if (again) {
          readNow();
        }
      })();
    };
    readSteps.current = readNow;
    readNow();
    return () => {
      // Closed: a read on its way shows nothing.
      stopped = true;
      readSteps.current = () => {
        // Not shown.
      };
    };
  }, [core, opened.id, workflow, withSteps]);

  useEffect(() => {
    const watch: RunWatch = async (session, onTold) =>
      await session.workflowResources.watchRun(workflow, opened.id, onTold);
    const following = followRunReads(
      core,
      () => new Map([[opened.id, watch]]),
      async (session) =>
        await session.workflowResources.run(workflow, opened.id),
      ended,
      (next) => {
        setRun(next);
        setFailure(undefined);
        // Read after the run, its steps are as far as it got.
        readSteps.current();
      },
      setFailure
    );
    retry.current = following.retry;
    return following.stop;
  }, [core, opened.id, workflow]);

  useEffect(() => {
    let stopped = false;
    const readRole = async (): Promise<void> => {
      try {
        const read = await core.withSession(
          async (session) => await session.workflowResources.get(workflow),
          undefined,
          { repeatable: true }
        );
        if (!stopped) {
          setBuilder(read.role === "builder");
        }
      } catch {
        // Not offered then: core would refuse the stop anyway.
      }
    };
    void readRole();
    return () => {
      stopped = true;
    };
  }, [core, workflow]);

  const stop = async (): Promise<void> => {
    const stopped = await core.withSession(
      async (session) =>
        await session.workflowResources.terminateRun(workflow, run.id)
    );
    // Its steps come with the telling of its end.
    setRun(stopped);
  };

  return {
    run,
    trace: shownSteps.trace,
    stepsFailure: shownSteps.failure,
    failure,
    retry: () => {
      retry.current();
    },
    // Only where reading again may help.
    retrySteps:
      shownSteps.passing === true
        ? () => {
            readSteps.current();
          }
        : undefined,
    builder,
    stop,
  };
};

/** Who started a run, in words, by its person's ID. */
export const useStartedBy = (names: Names) => {
  const { t } = useLingui();
  return (principal: string): string =>
    principal === names.me ? t`You` : personOf(names, principal);
};
