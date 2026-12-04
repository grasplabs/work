import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Stepper } from "@grasp-os/ui/components/stepper";
import type { StepperStep } from "@grasp-os/ui/components/stepper";
import { Text } from "@grasp-os/ui/components/text";
import {
  CheckIcon,
  FileIcon,
  HistoryIcon,
  Icon,
  MailIcon,
  RefreshCwIcon,
  RepeatIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { AppMark, apps } from "../canvas/app-mark.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, ExactMark, Fact, SwitchRow } from "./panel-parts.tsx";
import { StepCard } from "./step-card.tsx";

// Retry and run again (concept/workflow-nodes only): not a step, two
// actions on a run the SDK does not offer yet. Retry goes on from the
// step that failed, with what the steps before it found; Run again starts
// at the top with the same input, every step again. Shown on a failed
// card and in the run's panel. Two directions:
//
// A, In the failure: Retry lives in what went wrong, on the card and in
//    the panel's alert; Run again is the run's own action in its head.
//    Under the alert, what a retry keeps.
// B, Choose, then go: the card keeps one small retry button; the panel
//    sets the two ways side by side, shows which steps run for the one
//    chosen, and has one button that does it.
//
// The sample: today's run of the invoice workflow stopped at booking the
// invoice, because Exact is not connected.

const styles = stylex.create({
  // The failed card's panel: the reason, then its one action.
  failure: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // B's one button, at the panel's foot, on its end.
  go: { display: "flex", justifyContent: "flex-end" },
  // Health's one button, the panel's whole width.
  whole: { alignSelf: "stretch" },
});

/** The run's steps, by name; the fourth one failed. */
const useRun = () => {
  const { t } = useLingui();
  const steps = [
    t`When an invoice arrives`,
    t`Read the invoice`,
    t`Look up the supplier`,
    t`Book the invoice in Exact`,
    t`Reply to Drukkerij Delta`,
  ];
  const failedAt = 3;
  return { steps, failedAt, failed: steps[failedAt] ?? "" };
};

/** The run's head: when it ran, the file it ran on, and its one action. */
const Head = ({
  onClose,
  actions,
}: {
  onClose: () => void;
  actions?: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      actions={actions}
      description="factuur-0412.pdf"
      icon={<IconTile icon={HistoryIcon} />}
      onClose={onClose}
      title={t`Run of today, 14:02`}
    />
  );
};

/** How a step stands in the failed run. */
const statusOf = (index: number, failedAt: number): StepperStep["status"] => {
  if (index < failedAt) {
    return "complete";
  }
  return index === failedAt ? "error" : "pending";
};

/** A: retry in what went wrong; run again in the head; what a retry keeps. */
const PanelFailure = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const run = useRun();
  const { failed } = run;
  return (
    <SidePanel aria-label={t`Run`} framed>
      <Head
        actions={
          <Button size="sm" variant="outline">
            <Icon icon={RepeatIcon} />
            {t`Run again`}
          </Button>
        }
        onClose={onClose}
      />
      <SidePanelContent>
        <Alert variant="destructive">
          <AlertTitle>{t`Stopped at ${failed}`}</AlertTitle>
          <AlertDescription>
            {t`Exact is not connected. Connect it, then retry: the run goes on from this step.`}
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline">
              {t`Retry from here`}
            </Button>
          </AlertAction>
        </Alert>
        <SidePanelSection flat title={t`What a retry keeps`}>
          <KeyValueList
            items={[
              {
                id: "steps",
                icon: CheckIcon,
                label: t`Steps done`,
                value: plural(run.failedAt, {
                  one: "# step, not run again",
                  other: "# steps, not run again",
                }),
              },
              {
                id: "input",
                icon: FileIcon,
                label: t`The invoice`,
                value: "factuur-0412.pdf",
              },
              {
                id: "mail",
                icon: MailIcon,
                label: t`Emails`,
                value: t`None sent twice`,
              },
            ]}
            orientation="horizontal"
          />
        </SidePanelSection>
        <SidePanelSection flat title={t`Steps`}>
          <Stepper
            aria-label={t`Steps`}
            orientation="vertical"
            steps={run.steps.map((label, index) => ({
              label,
              status: statusOf(index, run.failedAt),
            }))}
            value={run.failedAt}
          />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** How to go on: from the failed step, or from the top. */
type Way = "retry" | "again";

/** B: the two ways side by side, which steps run, and one button. */
const PanelChoose = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const run = useRun();
  const [way, setWay] = useState<Way>("retry");
  const { failed } = run;
  const kept = t`Kept`;
  const runs = t`Runs again`;
  const steps: StepperStep[] = run.steps.map((label, index) => {
    const keeps = way === "retry" && index < run.failedAt;
    return {
      label,
      description: keeps ? kept : runs,
      status: keeps ? "complete" : "pending",
    };
  });
  return (
    <SidePanel aria-label={t`Run`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection flat title={t`How to go on`}>
          <ItemGroup aria-label={t`How to go on`}>
            <Item
              active={way === "retry"}
              onClick={() => {
                setWay("retry");
              }}
              size="sm"
            >
              <ItemContent>
                <ItemTitle>{t`Retry from ${failed}`}</ItemTitle>
                <ItemDescription>
                  {t`Keeps what the steps before it found. This step and the ones after it run.`}
                </ItemDescription>
              </ItemContent>
            </Item>
            <Item
              active={way === "again"}
              onClick={() => {
                setWay("again");
              }}
              size="sm"
            >
              <ItemContent>
                <ItemTitle>{t`Run again with the same invoice`}</ItemTitle>
                <ItemDescription>
                  {t`Starts at the top with factuur-0412.pdf. Every step runs again, emails too.`}
                </ItemDescription>
              </ItemContent>
            </Item>
          </ItemGroup>
        </SidePanelSection>
        <SidePanelSection flat title={t`What runs`}>
          <Stepper
            aria-label={t`What runs`}
            orientation="vertical"
            steps={steps}
            value={way === "retry" ? run.failedAt : 0}
          />
        </SidePanelSection>
        <div {...stylex.props(styles.go)}>
          <Button size="sm">
            <Icon icon={way === "retry" ? RefreshCwIcon : RepeatIcon} />
            {way === "retry" ? t`Retry from this step` : t`Run again`}
          </Button>
        </div>
      </SidePanelContent>
    </SidePanel>
  );
};

/** The two ways to go on, as rows to pick from. */
const Ways = ({ way, onPick }: { way: Way; onPick: (next: Way) => void }) => {
  const { t } = useLingui();
  const { failed } = useRun();
  return (
    <ItemGroup aria-label={t`How to go on`}>
      <Item
        active={way === "retry"}
        onClick={() => {
          onPick("retry");
        }}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>{t`Retry from ${failed}`}</ItemTitle>
          <ItemDescription>
            {t`Keeps what the steps before it found. This step and the ones after it run.`}
          </ItemDescription>
        </ItemContent>
      </Item>
      <Item
        active={way === "again"}
        onClick={() => {
          onPick("again");
        }}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>{t`Run again with the same invoice`}</ItemTitle>
          <ItemDescription>
            {t`Starts at the top with factuur-0412.pdf. Every step runs again, emails too.`}
          </ItemDescription>
        </ItemContent>
      </Item>
    </ItemGroup>
  );
};

/** Health: the agent step's layout, for a step a run failed at. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const run = useRun();
  const { failed } = run;
  const [way, setWay] = useState<Way>("retry");
  const kept = t`Kept`;
  const runs = t`Runs again`;
  const chosen: StepperStep[] = run.steps.map((label, index) => {
    const keeps = way === "retry" && index < run.failedAt;
    return {
      label,
      description: keeps ? kept : runs,
      status: keeps ? "complete" : "pending",
    };
  });
  return (
    <HealthPanel
      line={t`Action · Exact`}
      mark={<ExactMark size="default" />}
      name={failed}
      onClose={onClose}
      overview={
        <>
          <Alert variant="destructive">
            <AlertTitle>{t`Exact is not connected`}</AlertTitle>
            <AlertDescription>
              {t`One run stopped here. Connect Exact, then retry: the run goes on from this step.`}
            </AlertDescription>
            <AlertAction>
              <Button size="xs" variant="outline">
                {t`Retry`}
              </Button>
            </AlertAction>
          </Alert>
          <SidePanelSection
            card={false}
            title={t`Last 7 days, against the week before`}
          >
            <StatGroup aria-label={t`Last 7 days`} columns={2}>
              <Stat
                change="+3"
                label={t`Runs failed here`}
                value="3"
                variant="warning"
              />
              <Stat
                change="+2"
                label={t`Fixed by a retry`}
                value="2"
                variant="success"
              />
              <Stat
                change="+1"
                label={t`Still waiting`}
                value="1"
                variant="warning"
              />
              <Stat
                change={t`Same`}
                label={t`Started over`}
                value="0"
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Runs failed here, each day`}
              area
              size="lg"
              summary={t`None until Exact was disconnected on Tuesday`}
              values={[0, 0, 0, 0, 1, 1, 1]}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Quick actions`}>
            <ItemGroup aria-label={t`Quick actions`}>
              <ActionRow
                icon={RefreshCwIcon}
                title={t`Retry the run that waits`}
              />
              <ActionRow
                icon={RepeatIcon}
                title={t`Run it again with the same invoice`}
              />
              <ActionRow icon={HistoryIcon} title={t`Open the run log`} />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="book_invoice" />
              <Fact label={t`Failed because`} value={t`Not connected`} />
              <Fact label={t`Changed`} value={t`Monday, by Sanne`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={
              <Badge size="sm" variant="destructive">
                {t`Failed`}
              </Badge>
            }
            card={false}
            title={t`Run 320, today at 14:02`}
          >
            <StatGroup aria-label={t`Run 320`} columns={3}>
              <Stat label={t`At step`} value={t`4 of 5`} />
              <Stat label={t`Took`} value="2 s" />
              <Stat label={t`Emails`} value="0" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection title={t`What a retry keeps`}>
            <ItemGroup aria-label={t`What a retry keeps`}>
              <Fact
                label={t`Steps done`}
                value={plural(run.failedAt, {
                  one: "# step, not run again",
                  other: "# steps, not run again",
                })}
              />
              <Fact label={t`The invoice`} value="factuur-0412.pdf" />
              <Fact label={t`Emails`} value={t`None sent twice`} />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`Steps`}>
            <Stepper
              aria-label={t`Steps`}
              orientation="vertical"
              steps={run.steps.map((label, index) => ({
                label,
                status: statusOf(index, run.failedAt),
              }))}
              value={run.failedAt}
            />
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`When a run fails here`}>
            <ItemGroup aria-label={t`When a run fails here`}>
              <SwitchRow
                line={t`As soon as Exact is connected again`}
                start
                title={t`Retry on its own`}
              />
              <SwitchRow
                line={t`Finance hears of each run that fails here`}
                start
                title={t`Tell someone`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Step`}>
            <ItemGroup aria-label={t`Step`}>
              <SwitchRow
                line={t`Runs wait here until it is on again`}
                start={false}
                title={t`Paused`}
              />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      setup={
        <>
          <SidePanelSection title={t`How to go on`}>
            <Ways onPick={setWay} way={way} />
          </SidePanelSection>
          <SidePanelSection card={false} title={t`What runs`}>
            <Stepper
              aria-label={t`What runs`}
              orientation="vertical"
              steps={chosen}
              value={way === "retry" ? run.failedAt : 0}
            />
          </SidePanelSection>
          <Button style={styles.whole}>
            <Icon icon={way === "retry" ? RefreshCwIcon : RepeatIcon} />
            {way === "retry" ? t`Retry from this step` : t`Run again`}
          </Button>
        </>
      }
      state={
        <Badge size="sm" variant="destructive">
          {t`Failed`}
        </Badge>
      }
    />
  );
};

/** A's card: failed, the reason and Retry in its panel. */
const CardFailure = () => {
  const { t } = useLingui();
  const { failed } = useRun();
  return (
    <StepCard
      ring="failed"
      status={{ word: t`Failed`, tone: "destructive" }}
      subtitle={t({
        message: "Exact · Action",
        context: "an app, then what the step is",
      })}
      tile={<AppMark app={apps.exact} size="lg" />}
      title={failed}
    >
      <span {...stylex.props(styles.failure)}>
        <Text size="sm">{t`Exact is not connected.`}</Text>
        <Button size="xs" variant="outline">
          <Icon icon={RefreshCwIcon} />
          {t`Retry`}
        </Button>
      </span>
    </StepCard>
  );
};

/** B's card: only its head, failed, with one small retry button. */
const CardButton = () => {
  const { t } = useLingui();
  const { failed } = useRun();
  return (
    <StepCard
      action={
        <Button
          aria-label={t`Retry from this step`}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={RefreshCwIcon} />
        </Button>
      }
      ring="failed"
      status={{ word: t`Failed`, tone: "destructive" }}
      subtitle={t({
        message: "Exact · Action",
        context: "an app, then what the step is",
      })}
      tile={<AppMark app={apps.exact} size="lg" />}
      title={failed}
    />
  );
};

export const rerunNode: NodeEntry = {
  id: "rerun",
  icon: RefreshCwIcon,
  name: msg({
    message: "Retry and run again",
    context: "actions on a workflow run",
  }),
  sdk: "new",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout on the step a run failed at: what went wrong with Retry in it, how often runs fail here, the two ways to go on, the failed run, and what happens next time.`,
      card: () => <CardFailure />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`In the failure`,
      idea: msg`Retry sits in what went wrong, on the card and in the alert; Run again is the run's own action, and the panel says what a retry keeps.`,
      card: () => <CardFailure />,
      panel: ({ onClose }) => <PanelFailure onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Choose, then go`,
      idea: msg`The two ways side by side; the steps show what runs for the one chosen, and one button does it.`,
      card: () => <CardButton />,
      panel: ({ onClose }) => <PanelChoose onClose={onClose} />,
    },
  ],
};
