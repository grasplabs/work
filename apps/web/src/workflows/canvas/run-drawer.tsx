import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  CodeBlock,
  CodeBlockContent,
} from "@grasp-os/ui/components/code-block";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  duration,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatDuration } from "../../format.ts";
import { wordsOf } from "./sample-lab.ts";
import type { SampleRun, StepRun } from "./sample-runs.ts";
import { useStepRunWord, whenOf } from "./step-panel.tsx";

// A run's drawer under the canvas (concept/workflow-canvas only), over
// the canvas's foot and never under it: the canvas shortens for it, the
// foot with the chat's bar and the zoom stays below, and the line between
// them is Damsko's Resizable handle, dragged or moved with the arrow keys. Four views: the
// runs, to go from one to another; the timeline, a bar a step for how
// long each took; what failed, in plain words; and what started it, as
// it came in. Opened by choosing a run; it goes with the run.

const rise = stylex.keyframes({
  from: { transform: `translateY(${space["6"]})`, opacity: 0 },
  to: { transform: "translateY(0)", opacity: 1 },
});

// The timeline's columns: a step's name and how long it took either side of its bar. Damsko has
// no token for a column's width.
const NAME_COLUMN = "14rem";
const TIME_COLUMN = "6rem";

const styles = stylex.create({
  // It comes up from the foot as it opens; under reduced motion it is there at once.
  drawer: {
    animationName: { default: rise, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
    boxSizing: "border-box",
    height: "100%",
    paddingInline: space["4"],
    paddingBlockStart: space["2"],
    overflowY: "auto",
    backgroundColor: colors.card,
  },
  // A step's row in the timeline: its name, its bar, how long.
  step: {
    display: "grid",
    gridTemplateColumns: `${NAME_COLUMN} minmax(0, 1fr) ${TIME_COLUMN}`,
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["1"],
  },
  track: {
    position: "relative",
    height: space["2"],
    borderRadius: radius.full,
    backgroundColor: colors.muted,
  },
  bar: {
    position: "absolute",
    insetBlock: 0,
    borderRadius: radius.full,
    backgroundColor: colors.mint,
  },
  barFailed: { backgroundColor: colors.destructive },
  barWaiting: { backgroundColor: colors.warning },
  // Room between the tabs and what they show.
  views: { display: "block", paddingBlockStart: space["3"] },
});

const at = stylex.create({
  // A bar from where the step began to where it ended, as shares of the run.
  span: (from: number, to: number) => ({
    insetInlineStart: `${String(from * 100)}%`,
    width: `${String(Math.max(0.6, (to - from) * 100))}%`,
  }),
});

/** How long, in its largest unit; under a second in ms. */
const took = (ms: number): string =>
  ms < 1000
    ? new Intl.NumberFormat(i18n.locale, {
        style: "unit",
        unit: "millisecond",
        unitDisplay: "short",
      }).format(ms)
    : formatDuration(ms);

/** The steps a run went through, in the order of the workflow. */
const stepsOf = (
  run: SampleRun,
  every: readonly DiagramTask[]
): { task: DiagramTask; step: StepRun }[] =>
  every.flatMap((task) => {
    const step = run.steps[task.id];
    return step === undefined || step.state === "skipped"
      ? []
      : [{ task, step }];
  });

/** A step's share of the timeline: on a root scale, so a long wait doesn't hide the rest. */
const weightOf = (ms: number | undefined): number => Math.sqrt(ms ?? 0) + 1;

/** Each step a bar: where it began and ended in the run, its length on a root scale so a long wait doesn't hide the rest. */
const Timeline = ({
  run,
  every,
}: {
  run: SampleRun;
  every: readonly DiagramTask[];
}) => {
  const steps = stepsOf(run, every);
  const weights = steps.map(({ step }) => weightOf(step.ms));
  const total = weights.reduce((sum, each) => sum + each, 0);
  const starts = weights.map((_, index) =>
    weights.slice(0, index).reduce((sum, each) => sum + each, 0)
  );
  return (
    <span>
      {steps.map(({ task, step }, index) => {
        const from = (starts[index] ?? 0) / total;
        const to = from + (weights[index] ?? 0) / total;
        return (
          <span key={task.id} {...stylex.props(styles.step)}>
            <Text size="sm" truncate>
              {task.label ?? task.id}
            </Text>
            <span {...stylex.props(styles.track)}>
              <span
                {...stylex.props(
                  styles.bar,
                  step.state === "failed" && styles.barFailed,
                  step.state === "waiting" && styles.barWaiting,
                  at.span(from, to)
                )}
              />
            </span>
            <Text color="muted" size="sm">
              {step.ms === undefined ? "" : took(step.ms)}
            </Text>
          </span>
        );
      })}
    </span>
  );
};

/** A run's drawer: its runs, timeline, errors and what started it. */
export const RunDrawer = ({
  run,
  runs,
  every,
  onRun,
}: {
  run: SampleRun;
  runs: readonly SampleRun[];
  every: readonly DiagramTask[];
  onRun: (id: string) => void;
}) => {
  const { t } = useLingui();
  const stepWord = useStepRunWord();
  const failed = stepsOf(run, every).filter(
    ({ step }) => step.state === "failed"
  );
  const errors = failed.length;
  const trigger = every.map((task) => run.steps[task.id]).find(Boolean);
  const input = JSON.stringify(
    Object.fromEntries(
      [...(trigger?.input ?? []), ...(trigger?.output ?? [])].map((fact) => [
        wordsOf(fact.label),
        wordsOf(fact.value),
      ])
    ),
    null,
    2
  );
  return (
    <section aria-label={t`This run`} {...stylex.props(styles.drawer)}>
      <Tabs defaultValue="timeline">
        <TabsList aria-label={t`This run`} variant="line">
          <TabsTrigger value="runs">{t`Runs`}</TabsTrigger>
          <TabsTrigger value="timeline">{t`Timeline`}</TabsTrigger>
          <TabsTrigger value="errors">{t`Errors (${errors})`}</TabsTrigger>
          <TabsTrigger value="input">{t`Input`}</TabsTrigger>
        </TabsList>
        <TabsContent value="runs">
          <span {...stylex.props(styles.views)}>
            <ItemGroup>
              {runs.map((each) => {
                const word = stepWord(each.state);
                const steps = Object.values(each.steps);
                const sum = steps.reduce(
                  (all, step) => all + (step.ms ?? 0),
                  0
                );
                const count = steps.filter(
                  (step) => step.state !== "skipped"
                ).length;
                const length = took(sum);
                return (
                  <Item
                    active={each.id === run.id}
                    key={each.id}
                    onClick={() => {
                      onRun(each.id);
                    }}
                    size="sm"
                  >
                    <ItemContent>
                      <ItemTitle>{whenOf(each.startedAgo)}</ItemTitle>
                      <ItemDescription>
                        {t`${count} steps · ${length}`}
                      </ItemDescription>
                    </ItemContent>
                    <Badge size="sm" variant={word.variant}>
                      {word.word}
                    </Badge>
                  </Item>
                );
              })}
            </ItemGroup>
          </span>
        </TabsContent>
        <TabsContent value="timeline">
          <span {...stylex.props(styles.views)}>
            <Timeline every={every} run={run} />
          </span>
        </TabsContent>
        <TabsContent value="errors">
          <span {...stylex.props(styles.views)}>
            {failed.length === 0 ? (
              <Text color="muted" size="sm">
                {t`Nothing failed in this run.`}
              </Text>
            ) : (
              failed.map(({ task, step }) => {
                const notConnected = step.error?.notConnected ?? "";
                return (
                  <Alert key={task.id} variant="destructive">
                    <AlertTitle>{task.label ?? task.id}</AlertTitle>
                    <AlertDescription>
                      {t`${notConnected} is not connected, so this step could not run. Connect it, then retry: the run goes on from this step.`}
                    </AlertDescription>
                  </Alert>
                );
              })
            )}
          </span>
        </TabsContent>
        <TabsContent value="input">
          <span {...stylex.props(styles.views)}>
            <CodeBlock language="json">
              <CodeBlockContent>{input}</CodeBlockContent>
            </CodeBlock>
          </span>
        </TabsContent>
      </Tabs>
    </section>
  );
};
