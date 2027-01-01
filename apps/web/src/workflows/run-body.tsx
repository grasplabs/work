import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { ItemGroup } from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { RunResultBookmark } from "../brain/run-bookmark.tsx";
import { notLoadedText } from "../core/load-from-core.tsx";
import { DecisionCard } from "../decisions/decision-card.tsx";
import type { Names } from "./activity-words.ts";
import {
  FixRun,
  RunReadFailed,
  RunResultView,
  StartedWithout,
} from "./run-detail.tsx";
import type { FollowedRun } from "./run-detail.tsx";
import { FileRow } from "./run-files.tsx";
import { failedStepOf, RunSteps } from "./run-steps.tsx";
import { WaitingForAiProvider } from "./runs.tsx";

// One run, the same on its own page (run-page.tsx) and over Workflow runs
// (run-panel.tsx), what a person asks of it first: where it failed, at
// which step, why and the way on; or the answer it waits for; or what it
// returned and the files it wrote. Then its steps, for its builders, and
// last what is only good to know. A failed run is never offered to run
// again: what it already sent would be sent twice.

const styles = stylex.create({
  body: { display: "grid", rowGap: space["6"], minWidth: 0 },
  section: { display: "grid", rowGap: space["3"], minWidth: 0 },
  // What a section's card holds, with the room round it a row's words have.
  held: {
    display: "grid",
    rowGap: space["3"],
    paddingBlock: space["4"],
    paddingInline: space["4"],
    minWidth: 0,
  },
  // Why it failed, and the way on under it.
  why: { display: "grid", justifyItems: "start", rowGap: space["3"] },
});

/** The level of a run's headings: under its page's title, or its panel's. */
type Level = 2 | 3;

const RunSection = ({
  title,
  level,
  children,
}: {
  title: string;
  level: Level;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.section)}>
      <Heading id={id} level={level} size="xs">
        {title}
      </Heading>
      {children}
    </section>
  );
};

/** What a section holds, on a card of its own. */
const Held = ({ children }: { children: ReactNode }) => (
  <Card padding="none">
    <div {...stylex.props(styles.held)}>{children}</div>
  </Card>
);

/** The files it finished writing, for who may download them. */
const RunFiles = ({
  workflow,
  run,
  level,
}: {
  workflow: string;
  run: WorkflowResourceRun;
  level: Level;
}) => {
  const { t, i18n } = useLingui();
  const { loaded, again } = useHeldCoreRead(
    // Read again once the run ends, with what it finished last.
    `${run.id} ${run.endedAt === null ? "going" : "ended"}`,
    async (session) =>
      await session.workflowResources.runFiles(workflow, run.id),
    run.id
  );
  const files = loaded?.state === "ready" ? (loaded.data ?? []) : [];
  const label = t`Files it wrote`;
  return (
    <>
      <RunReadFailed
        failure={loaded === undefined ? undefined : notLoadedText(loaded, i18n)}
        retry={again}
      />
      {files.length === 0 ? null : (
        <RunSection level={level} title={label}>
          <Card padding="none">
            <ItemGroup separated aria-label={label}>
              {files.map((file) => (
                <FileRow
                  key={file.id}
                  file={file}
                  run={run.id}
                  workflow={workflow}
                />
              ))}
            </ItemGroup>
          </Card>
        </RunSection>
      )}
    </>
  );
};

/** Where it failed and why, and what the reader can do about it. */
const RunFailed = ({
  followed: { run, trace, builder },
  seesResult,
}: {
  followed: FollowedRun;
  seesResult: boolean;
}) => {
  const { t } = useLingui();
  const step = failedStepOf(trace, run.error?.code);
  const name = step?.name ?? "";
  return (
    <Alert variant="destructive">
      <AlertTitle>
        {step === undefined
          ? t`It stopped before it finished`
          : t`It stopped at “${name}”`}
      </AlertTitle>
      <AlertDescription>
        <div {...stylex.props(styles.why)}>
          <RunResultView builder={builder} run={run} seesResult={seesResult} />
          {builder ? (
            <FixRun
              run={run}
              step={step?.id}
              // Its input goes with its details, and is theirs and admins' to see.
              tests={seesResult && trace?.detailsRemoved === false}
            />
          ) : (
            <Text color="muted" size="sm">
              {t`Let whoever builds this workflow know: they can see where it stopped and change it.`}
            </Text>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
};

/** What it returned, open: the outcome the reader came for; or, where core kept it from them, who sees it. */
const RunReturned = ({
  followed: { run, builder },
  seesResult,
  level,
}: {
  followed: FollowedRun;
  seesResult: boolean;
  level: Level;
}) => {
  const { t } = useLingui();
  const view = (
    <RunResultView builder={builder} run={run} seesResult={seesResult} />
  );
  return run.result === undefined ? (
    view
  ) : (
    <RunSection level={level} title={t`What it returned`}>
      <Held>{view}</Held>
    </RunSection>
  );
};

/** What a run that goes on waits for, where that is no one's answer. */
const RunGoing = ({ run }: { run: WorkflowResourceRun }) => {
  const { t } = useLingui();
  if (run.aiProvider !== undefined) {
    return (
      <Text size="sm">
        <WaitingForAiProvider wait={run.aiProvider} />
      </Text>
    );
  }
  return run.status === "paused" ? (
    <Text size="sm">{t`It waits for someone or something before it goes on.`}</Text>
  ) : null;
};

export const RunBody = ({
  workflow,
  followed,
  names,
  admin,
  level,
  children,
  onAnswered,
}: {
  workflow: string;
  followed: FollowedRun;
  names: Names;
  /** Whether the reader is one of the organization's admins. */
  admin: boolean;
  level: Level;
  /** What its page adds under its steps, for its builders. */
  children?: ReactNode;
  /** Called once the answer it waited for is given here. */
  onAnswered: () => void;
}) => {
  const { t } = useLingui();
  const {
    run,
    decision,
    waits,
    trace,
    stepsFailure,
    failure,
    retry,
    retrySteps,
    builder,
  } = followed;
  const going = run.endedAt === null;
  const failed = run.status === "failed";
  const seesResult = run.principal === names.me || admin;
  return (
    <div {...stylex.props(styles.body)}>
      <RunReadFailed failure={failure} retry={retry} />
      {failed ? (
        <RunFailed followed={followed} seesResult={seesResult} />
      ) : (
        <RunReturned
          followed={followed}
          level={level}
          seesResult={seesResult}
        />
      )}
      {going && decision ? (
        <DecisionCard
          decision={decision}
          key={decision.id}
          level={level}
          onAnswered={onAnswered}
          // Its workflow is named over it already.
          showSource={false}
        />
      ) : null}
      {going && decision !== undefined && !waits ? (
        <RunGoing run={run} />
      ) : null}
      <RunFiles level={level} run={run} workflow={workflow} />
      {builder ? (
        <RunSection
          level={level}
          title={t({ message: "Run steps", context: "the steps of one run" })}
        >
          <Held>
            <RunSteps
              failed={failed}
              failure={stepsFailure}
              retry={retrySteps}
              trace={trace}
            />
          </Held>
          {children}
        </RunSection>
      ) : null}
      <StartedWithout run={run} />
      <RunResultBookmark person={names.me} run={run} />
    </div>
  );
};
