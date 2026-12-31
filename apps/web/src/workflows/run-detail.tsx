import type { DecisionView } from "@grasp-os/shared/decisions";
import { expectedMessageOf } from "@grasp-os/shared/errors";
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
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { isTransient } from "../core/core.ts";
import type { Session } from "../core/core.ts";
import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { codeText, failureText } from "../errors/error-words.ts";
import { formatSince } from "../format.ts";
import { LoadingLines } from "../frame/page-states.tsx";
import { personOf, versionName } from "./activity-words.ts";
import type { Names, VersionLabels } from "./activity-words.ts";
import { useFocusLanding } from "./focus-landing.ts";
import {
  holdsSubjectKey,
  useSubjectNames,
  useWorkflowPeople,
} from "./people-names.ts";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";
import { ResultValue } from "./run-result.tsx";
import { runSourceLabels, runStatusLabels, runToneOf } from "./run-status.ts";
import type { AnyRunStatus } from "./run-status.ts";
import { durationWords, tookMs } from "./runs-view.ts";

// What a run of an independent workflow shows wherever it is shown (its
// page, run-page.tsx; a test's rows): its status as a Badge, the kept
// values it started without, what it returned or why it failed as far as
// the reader may see it (only the person it acted for and the
// organization's admins see that: it can hold what the run read for
// them), who started it, and the run read again each time it changed
// (run-reads.ts), with the stop its builders may give it.

const styles = stylex.create({
  // Why it failed and its details, flush with the alert's title over them.
  error: {
    display: "grid",
    justifyItems: "start",
    rowGap: space["2"],
    minWidth: 0,
  },
  // The ways on from a failed run, side by side while they fit.
  ways: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  facts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["1"],
  },
  // The facts' line, clipped at its start: what wraps loses the dot before it.
  factLine: { display: "block", overflow: "hidden", minWidth: 0 },
  // Each fact after the first set off by the middle dot before it, in one
  // dot's room, pulled out of sight at the start of every line: no line
  // ends or starts on a dot alone, and its words keep their dots. A fact
  // that wraps in itself goes on under its own words, the dot's room
  // outside them.
  factList: {
    display: "flex",
    flexWrap: "wrap",
    marginInlineStart: `calc(-1 * ${space["3"]})`,
  },
  firstFact: { marginInlineStart: space["3"] },
  fact: { position: "relative", paddingInlineStart: space["3"] },
  dot: {
    position: "absolute",
    insetInlineStart: 0,
    width: space["3"],
    textAlign: "center",
  },
  named: { display: "grid", rowGap: space["3"], minWidth: 0, outline: "none" },
  // Why a read failed, with the press that reads again under it.
  readFailed: {
    display: "grid",
    justifyItems: "start",
    rowGap: space["2"],
  },
});

/**
 * Why a step or a start failed, by its code alone: the page's words for
 * it, else core's where core has them (the workflow errors register with
 * `@grasp-os/shared/workflow-resources`), else its code.
 */
export const failureOf = (code: string): string =>
  codeText(code, expectedMessageOf(code) ?? code);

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

/** What a run returned, whom it names by name, once those are read. */
const NamedResult = ({
  workflow,
  value,
}: {
  workflow: string;
  value: unknown;
}) => {
  const { t } = useLingui();
  const { people, reading, unread, again, regained } = useWorkflowPeople(
    workflow,
    true
  );
  const nameOf = useSubjectNames(people);
  const shown = useRef<HTMLDivElement>(null);
  // Try again goes with the names it brought.
  useFocusLanding(regained, () => shown.current);
  return reading ? (
    <LoadingLines lines={1} />
  ) : (
    <div ref={shown} tabIndex={-1} {...stylex.props(styles.named)}>
      <RunReadFailed
        failure={
          unread ? t`Grasp couldn't read people's names just now.` : undefined
        }
        retry={again}
      />
      <ResultValue nameOf={nameOf} value={value} />
    </div>
  );
};

/**
 * What a run of `workflow` returned, in words. Whom it names shows by name
 * to its `builder`s, who may read those names; a text that only looks like
 * a key, of nobody known, stays as it is.
 */
export const WorkflowResult = ({
  workflow,
  value,
  builder,
}: {
  workflow: string;
  value: unknown;
  builder: boolean;
}) =>
  builder && holdsSubjectKey(value) ? (
    <NamedResult value={value} workflow={workflow} />
  ) : (
    <ResultValue value={value} />
  );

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
 * the run read them as unset (core's workflows/state.ts).
 */
export const StartedWithout = ({
  run,
}: {
  run: Pick<WorkflowResourceRun, "stateWithheld">;
}) => {
  const { t } = useLingui();
  const count = run.stateWithheld;
  if (count === undefined) {
    return null;
  }
  return (
    <Text color="muted" size="sm">
      {t`${plural(count, {
        one: "This run started without # kept value: it came from something that has since been removed.",
        other:
          "This run started without # kept values: they came from something that has since been removed.",
      })}`}
    </Text>
  );
};

/** A run's name among its workflow's others: what started it, and when. */
export const useRunTitle = () => {
  const { i18n } = useLingui();
  return ({
    source,
    createdAt,
  }: Pick<WorkflowResourceRun, "source" | "createdAt">): string =>
    `${i18n._(runSourceLabels[source])} · ${formatSince(createdAt)}`;
};

/** Whom a run acts for, in words: who started it by hand, else whose access it has. */
export const useRunPerson = (names: Names) => {
  const { t } = useLingui();
  return ({
    source,
    principal,
  }: Pick<WorkflowResourceRun, "source" | "principal">): string => {
    const own = principal === names.me;
    const who = personOf(names, principal);
    if (source === "person") {
      return own
        ? t({ message: "By you", context: "who started a workflow run" })
        : t({ message: `By ${who}`, context: "who started a workflow run" });
    }
    return own
      ? t({ message: "Acts for you", context: "whose access a run has" })
      : t({ message: `Acts for ${who}`, context: "whose access a run has" });
  };
};

/** A run at a glance, under its title: how it stands, how long it took, whom it acts for and its version. */
export const RunFacts = ({
  run,
  waits,
  names,
  labels,
  title,
}: {
  run: WorkflowResourceRun;
  /** Whether it waits for an answer the reader may give. */
  waits: boolean;
  names: Names;
  /** Each version's label, as History names it: its version is named so everywhere. */
  labels: VersionLabels;
  /** The run's own name, where the title over it says its workflow's. */
  title?: string;
}) => {
  const { t, i18n } = useLingui();
  const person = useRunPerson(names)(run);
  const shown = waits ? "waiting" : run.status;
  const version = versionName(labels, run.version);
  const ms = tookMs(run);
  const took = ms === undefined ? undefined : durationWords(ms, i18n.locale);
  return (
    <span {...stylex.props(styles.facts)}>
      <Badge dot variant={runToneOf(shown)}>
        {i18n._(runStatusLabels[shown])}
      </Badge>
      <Text as="span" color="muted" size="sm">
        <span {...stylex.props(styles.factLine)}>
          <span {...stylex.props(styles.factList)}>
            {(
              [
                ["title", title],
                [
                  "took",
                  took === undefined
                    ? undefined
                    : t({
                        message: `Took ${took}`,
                        context: "how long a workflow run took",
                      }),
                ],
                ["person", person],
                ["version", t`Version ${version}`],
              ] as const
            )
              .filter(([, part]) => part !== undefined)
              .map(([key, part], index) =>
                index === 0 ? (
                  <span key={key} {...stylex.props(styles.firstFact)}>
                    {part}
                  </span>
                ) : (
                  <span key={key} {...stylex.props(styles.fact)}>
                    <span {...stylex.props(styles.dot)}> · </span>
                    {part}
                  </span>
                )
              )}
          </span>
        </span>
      </Text>
    </span>
  );
};

/**
 * The failures that end once someone gives the workflow access again: to
 * a connection, an App or an event it uses.
 */
const accessCodes: ReadonlySet<string | null> = new Set([
  "workflow.binding_unapproved",
  "workflow.call_denied",
  "workflow.event_denied",
  "workflow.event_unconsented",
]);

/**
 * For who builds the workflow, the ways on from a failed run: to what it may
 * use where that stopped it, else to the step it stopped at in the draft;
 * and, where the reader sees what it started with, a test of the draft on
 * that. Only a test: the run itself is never made again.
 */
export const FixRun = ({
  run,
  step,
  tests,
}: {
  run: WorkflowResourceRun;
  /** The step it stopped at, by ID, where that is known. */
  step: string | undefined;
  /** Whether the draft can be tested on its input. */
  tests: boolean;
}) => {
  const { t } = useLingui();
  const params = { workflow: run.workflowId };
  const access = accessCodes.has(run.error?.code ?? null);
  const open =
    step === undefined ? t`Fix it in the workflow` : t`Open this step`;
  return (
    <span {...stylex.props(styles.ways)}>
      <Button asChild size="sm">
        <Link
          params={params}
          search={access ? { view: "settings", section: "files" } : { step }}
          to="/workflows/$workflow"
        >
          {access ? t`Open What it may use` : open}
        </Link>
      </Button>
      {tests ? (
        <Button asChild size="sm" variant="outline">
          <Link
            params={params}
            search={{ testRun: run.id }}
            to="/workflows/$workflow"
          >
            {t`Test in draft`}
          </Link>
        </Button>
      ) : null}
    </span>
  );
};

/**
 * What an ended run returned, or why it failed, as far as the reader may
 * see, flush with what it stands under; or, where core kept it from them,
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
      <div {...stylex.props(styles.error)}>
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
    return (
      <WorkflowResult
        builder={builder}
        value={run.result}
        workflow={run.workflowId}
      />
    );
  }
  // Core keeps the result from whoever may not see it, and says nothing
  // of one that is gone (a run cancelled, or kept past its retention).
  return seesResult ? null : (
    <Text color="muted" size="sm">
      {t`Only the person it ran for and the company's admins see what it returned or why it failed.`}
    </Text>
  );
};

/** A run's steps as shown. */
interface ShownSteps {
  trace?: WorkflowRunTrace;
  /** Why its steps' last read failed. */
  failure?: string;
  /** Whether that failure may pass, so reading again may help. */
  passing?: boolean;
}

/**
 * `shown`, a decision its run no longer waits for, as core has it now: how
 * it ended, for its card to say, read again while what it asks couldn't be
 * checked; none once the reader may no longer see it.
 */
const endedDecision = async (
  session: Session,
  shown: DecisionView | null
): Promise<DecisionView | null> => {
  if (
    shown === null ||
    (shown.status !== "open" && shown.withheld !== "unchecked")
  ) {
    return shown;
  }
  try {
    return await session.decisions.get(shown.id);
  } catch (error) {
    if (isTransient(error)) {
      throw error;
    }
    return null;
  }
};

/**
 * Run `opened`, read again each time it changed until it ended, with the
 * answer it waits for, where the reader may give it, which stays, saying
 * how it ended, until the run asks for another or ends; and the stop. For its
 * workflow's builders (`builder`), who alone may stop it or see its steps,
 * what it did step by step (`trace`) is read with it and after
 * each read of the run, as a read of its own, one at a time: a steps read
 * that fails never fails the run's, and says why in their place
 * (`stepsFailure`). A failure that
 * may pass keeps what was read before, with `retrySteps`; one that won't
 * (a refusal) shows alone, what was read before gone with it.
 */
export const useFollowedRun = (
  workflow: string,
  opened: WorkflowResourceRun,
  builder: boolean
) => {
  const core = useCore();
  const [run, setRun] = useState(opened);
  // Not known until the run's first read; null where it asked nothing.
  const [decision, setDecision] = useState<DecisionView | null>();
  const [failure, setFailure] = useState<string>();
  const [shownSteps, setShownSteps] = useState<ShownSteps>({});
  const retry = useRef<() => void>(() => {
    // Nothing read yet.
  });
  const readSteps = useRef<() => void>(() => {
    // Not shown.
  });

  useEffect(() => {
    // Not theirs to see: nothing is read.
    let stopped = !builder;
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
    return () => {
      // Closed: a read on its way shows nothing.
      stopped = true;
      readSteps.current = () => {
        // Not shown.
      };
    };
  }, [core, opened.id, workflow, builder]);

  useEffect(() => {
    const watch: RunWatch = async (session, onTold) =>
      await session.workflowResources.watchRun(workflow, opened.id, onTold);
    let shown: DecisionView | null = null;
    const following = followRunReads(
      core,
      () => new Map([[opened.id, watch]]),
      async (session) => {
        const read = await session.workflowResources.run(workflow, opened.id);
        if (ended(read)) {
          return { run: read, decision: null };
        }
        const waiting = await session.decisions.waiting(workflow, read.id);
        const [asked] = waiting.items;
        return {
          run: read,
          decision: asked ?? (await endedDecision(session, shown)),
        };
      },
      (read) => ended(read.run),
      (read) => {
        setRun(read.run);
        shown = read.decision;
        setDecision(read.decision);
        setFailure(undefined);
        // Read after the run, its steps are as far as it got.
        readSteps.current();
      },
      (reason) => {
        setFailure(reason);
        // They may be read though the run couldn't, or say why not.
        readSteps.current();
      }
    );
    retry.current = following.retry;
    return following.stop;
  }, [core, opened.id, workflow]);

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
    /** The answer it waits for, or, while it goes on, waited for last; null for none, undefined until that is read. */
    decision,
    /** Whether it waits for that answer. */
    waits: !ended(run) && decision?.status === "open",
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

/** A followed run, as `useFollowedRun` answers it. */
export type FollowedRun = ReturnType<typeof useFollowedRun>;
