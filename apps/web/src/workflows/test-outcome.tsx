import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Text } from "@grasp-os/ui/components/text";
import { colors, radius } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { codeText } from "../errors/error-words.ts";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";
import { stepName } from "./canvas/step-words.ts";
import { stepRecordAt } from "./draft-document.ts";
import { holdsSubjectKey } from "./people-names.ts";
import { StartedWithout, WorkflowResult } from "./run-detail.tsx";
import { endsUnseen } from "./run-status.ts";
import { durationWords } from "./runs-view.ts";
import { ShortValue, Simulated } from "./test-answers.tsx";
import { testStyles } from "./test-draft.styles.ts";
import { mayHaveFailed, nameOf, stopsFor, waitKinds } from "./test-run.ts";
import type { Shown, Tested } from "./test-run.ts";
import { usedParts } from "./test-samples.ts";
import { filledIn } from "./test-values.ts";

// How a test stands, as its window's title says it, and what it came to once
// it is over: what it returned or where it stopped, and what was simulated on
// the way.

const styles = stylex.create({
  note: {
    backgroundColor: colors.muted,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
});

/** How a test stands, as its window's title says it. */
export const useStanding = () => {
  const { t } = useLingui();
  return (shown: Shown | undefined): string => {
    const run = shown?.run;
    if (run === undefined || run.endedAt === null) {
      return t`Testing the draft`;
    }
    if (run.status === "completed") {
      // To its end, whatever was decided on the way: what was says so below.
      return endsUnseen(run) ? t`The test ended` : t`The draft ran to its end`;
    }
    if (shown?.stop !== undefined) {
      return t`The draft stopped this run`;
    }
    return run.status === "cancelled"
      ? t`You stopped the test`
      : t`The test didn't finish`;
  };
};

/** What a test simulated on its way, in the order it did. */
const Used = ({
  shown,
  tested: { given, called, scope, source },
  people,
  onChange,
}: {
  shown: Shown;
  tested: Tested;
  /** Whom its samples name, once read. */
  people: PeopleAndTeams | null;
  /** Opens a sample to change it. */
  onChange: (key: string) => void;
}) => {
  const { t } = useLingui();
  const used = usedParts(
    given.parts,
    shown.trace.steps.map((step) => step.task)
  );
  const label = t`What was simulated`;
  return used.length === 0 ? null : (
    <div {...stylex.props(testStyles.section)}>
      <h3 {...stylex.props(testStyles.heading)}>{label}</h3>
      <Simulated
        given={given}
        label={label}
        onOpen={onChange}
        parts={used}
        people={people}
        sentTo={({ step, kind }) =>
          step !== undefined &&
          (kind === "teammate" ||
            (kind === "app" && called.get(step.id)?.readOnly === false))
            ? filledIn(
                stepRecordAt(source, step.pointer)?.args,
                scope,
                t`Worked out as it runs`
              )
            : undefined
        }
      />
    </div>
  );
};

/** How long a test took, and that it went past its waits, if it came to any. */
export const useTookWords = () => {
  const { t, i18n } = useLingui();
  return ({ run, trace }: Shown, tasks: readonly DiagramTask[]): string => {
    const waited = tasks.some(
      ({ id, kind }) =>
        waitKinds.has(kind) && trace.steps.some((step) => step.task === id)
    );
    const took = durationWords(
      Date.parse(run.endedAt ?? run.createdAt) - Date.parse(run.createdAt),
      i18n.locale
    );
    return waited
      ? t`It ran in ${took}, with its waits skipped.`
      : t`It ran in ${took}.`;
  };
};

/** What one test run came to: what it returned, or where it stopped and why. */
export const Outcome = ({
  shown,
  tested,
  reaches,
  people,
  onChange,
}: {
  shown: Shown;
  tested: Tested;
  /** Whether a live run would reach a connection or an App. */
  reaches: boolean;
  /** Whom its samples name, once read. */
  people: PeopleAndTeams | null;
  /** Opens a sample to change it. */
  onChange: (key: string) => void;
}) => {
  const { t } = useLingui();
  const { tasks } = tested;
  const { run, trace, stop } = shown;
  // Unnamed where a stop gives the same error: either may have ended it.
  const failed =
    stopsFor(run, tasks).length === 0
      ? mayHaveFailed(run, trace).at(-1)
      : undefined;
  const at =
    stop?.step === undefined ? nameOf(tasks, failed) : stepName(stop.step);
  let where = at === undefined ? t`Why it stopped` : t`It stopped at ${at}`;
  if (stop !== undefined && stop.step === undefined) {
    where = t`It reached a step that stops the run`;
  } else if (run.status === "completed") {
    // It ran to its end: core only keeps what it returned from the reader.
    where = t`You can't see its result`;
  }
  const { result } = run;
  return (
    <>
      {run.error === undefined ? null : (
        <Alert variant={stop === undefined ? "destructive" : "info"}>
          <AlertTitle>{where}</AlertTitle>
          <AlertDescription>
            {codeText(run.error.code, run.error.message)}
          </AlertDescription>
        </Alert>
      )}
      {run.error === undefined &&
      result === undefined &&
      run.status !== "cancelled" ? (
        <Text color="muted" size="sm">
          {t`What came of it can't be shown: it's no longer kept, or you don't have access to everything this workflow used.`}
        </Text>
      ) : null}
      {run.stateWithheld === undefined ? null : (
        <div {...stylex.props(styles.note)}>
          <StartedWithout run={run} />
        </div>
      )}
      {run.status === "completed" && result !== undefined ? (
        <div {...stylex.props(testStyles.section)}>
          <h3
            {...stylex.props(testStyles.heading)}
          >{t`What it would return`}</h3>
          {result === null ? (
            <Text color="muted" size="sm">
              {t`Nothing, as the draft says.`}
            </Text>
          ) : (
            <div {...stylex.props(testStyles.result)}>
              {holdsSubjectKey(result) ? (
                <WorkflowResult
                  builder
                  value={result}
                  workflow={run.workflowId}
                />
              ) : (
                <ShortValue value={result} />
              )}
            </div>
          )}
          {reaches ? (
            <Text color="muted" size="xs">
              {t`It worked with samples. A live run also needs access to the apps and connections it uses.`}
            </Text>
          ) : null}
        </div>
      ) : null}
      <Used tested={tested} onChange={onChange} people={people} shown={shown} />
    </>
  );
};
