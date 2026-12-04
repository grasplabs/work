import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { NumberField } from "@grasp-os/ui/components/number-field";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
  SidePanelSectionAdd,
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Stepper } from "@grasp-os/ui/components/stepper";
import type { StepperStep } from "@grasp-os/ui/components/stepper";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowRightIcon,
  BellIcon,
  CircleAlertIcon,
  ClockIcon,
  HistoryIcon,
  Icon,
  MailIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  TrendingUpIcon,
} from "@grasp-os/ui/lib/icons";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { AppMark, apps } from "../canvas/app-mark.tsx";
import { Pill } from "../canvas/card-pill.tsx";
import { Choice } from "./choice.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, ExactMark, Fact, SwitchRow } from "./panel-parts.tsx";
import { PillRow, StepCard } from "./step-card.tsx";

// Try, and handle a failure (concept/workflow-nodes only): the SDK's `try`
// step. It runs the steps inside it; when one fails with the failure it
// names (Exact is busy, or one of the workflow's own, such as an invoice
// that was rejected), it tries them again up to five times in all, with a
// wait between that stays the same, grows a little or doubles, and when
// they still fail it runs the steps for that case. One failure case per
// step. Two directions:
//
// A, Rows: the steps tried, the failure and the retry as rows, then the
//    steps for when it still fails.
// B, The retry told as a run: tries and waits set, then laid out as the
//    run would go when Exact stays busy, so the waits read as times.

/** How the wait between tries grows. */
type Growth = "same" | "more" | "double";

/** The step's sample settings, shared by both directions. */
const useTry = () => {
  const { t } = useLingui();
  const [tries, setTries] = useState(3);
  const [growth, setGrowth] = useState<Growth>("double");
  const failures = [
    { value: "busy", label: t`Exact is busy` },
    { value: "any", label: t`Any failure` },
    { value: "rejected", label: t`The invoice was rejected` },
  ];
  const waits = [
    { value: "10s", label: t`10 seconds` },
    { value: "1m", label: t`1 minute` },
    { value: "5m", label: t`5 minutes` },
  ];
  const growths: readonly { value: Growth; label: string }[] = [
    { value: "same", label: t`Stays the same` },
    { value: "more", label: t`Grows a little` },
    { value: "double", label: t`Doubles` },
  ];
  const counts = [1, 2, 3, 4, 5].map((count) => ({
    value: String(count),
    label: plural(count, { one: "# try", other: "# tries" }),
  }));
  return {
    tries,
    setTries,
    growth,
    setGrowth,
    failures,
    waits,
    growths,
    counts,
  };
};

/** The panel's head: the step's tile and its name. */
const Head = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      icon={<IconTile icon={ShieldAlertIcon} />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`Book it, and try again if Exact is busy`}
    />
  );
};

/** A list of steps, inside the try or for when it still fails. */
const Steps = ({
  label,
  names,
}: {
  label: string;
  names: readonly { id: string; name: string; app?: boolean }[];
}) => (
  <ItemGroup aria-label={label}>
    {names.map((step) => (
      <Item key={step.id} size="xs" variant="outline">
        <ItemMedia variant="icon">
          {step.app === true ? (
            <AppMark app={apps.exact} size="xs" />
          ) : (
            <Icon icon={MailIcon} />
          )}
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{step.name}</ItemTitle>
        </ItemContent>
      </Item>
    ))}
  </ItemGroup>
);

/** Adds a step to a list: the one action of its section. */
const AddStep = () => {
  const { t } = useLingui();
  return (
    <Button size="xs" variant="ghost">
      <Icon icon={PlusIcon} />
      {t`Add a step`}
    </Button>
  );
};

/** A: the steps tried, the failure and the retry as rows, then the rest. */
const PanelRows = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const rule = useTry();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection action={<AddStep />} flat title={t`Tries`}>
          <Steps
            label={t`Tries`}
            names={[
              { id: "book", name: t`Book the invoice in Exact`, app: true },
            ]}
          />
        </SidePanelSection>
        <SidePanelSection title={t`When it fails`}>
          <KeyValueList
            items={[
              {
                id: "code",
                icon: CircleAlertIcon,
                label: t`Failure`,
                value: (
                  <Choice
                    items={rule.failures}
                    label={t`Failure`}
                    start="busy"
                  />
                ),
              },
              {
                id: "attempts",
                icon: RefreshCwIcon,
                label: t`Tries in all`,
                value: (
                  <Choice
                    items={rule.counts}
                    label={t`Tries in all`}
                    start="3"
                  />
                ),
              },
              {
                id: "delay",
                icon: ClockIcon,
                label: t`Waits between`,
                value: (
                  <Choice
                    items={rule.waits}
                    label={t`Waits between`}
                    start="1m"
                  />
                ),
              },
              {
                id: "backoff",
                icon: TrendingUpIcon,
                label: t`The wait`,
                value: (
                  <Choice
                    items={rule.growths}
                    label={t`The wait`}
                    start="double"
                  />
                ),
              },
            ]}
            orientation="horizontal"
          />
        </SidePanelSection>
        <SidePanelSection
          action={<AddStep />}
          flat
          title={t`If it still fails`}
        >
          <Steps
            label={t`If it still fails`}
            names={[{ id: "tell", name: t`Tell Finance in Outlook` }]}
          />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** The wait before a try, in minutes, from one minute and how it grows. */
const waitBefore = (tryIndex: number, growth: Growth) => {
  if (growth === "same") {
    return 1;
  }
  return growth === "more" ? tryIndex : 2 ** (tryIndex - 1);
};

/** B: tries and how the wait grows, then the run as it would go. */
const PanelTimeline = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const rule = useTry();
  const steps: StepperStep[] = [{ label: t`First try`, status: "error" }];
  for (let index = 1; index < rule.tries; index += 1) {
    const minutes = waitBefore(index, rule.growth);
    steps.push({
      label: t`Try again`,
      description: plural(minutes, {
        one: "After # minute",
        other: "After # minutes",
      }),
      status: "error",
    });
  }
  steps.push({ label: t`Tell Finance in Outlook`, status: "active" });
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <KeyValueList
          items={[
            {
              id: "code",
              icon: CircleAlertIcon,
              label: t`Failure`,
              value: (
                <Choice items={rule.failures} label={t`Failure`} start="busy" />
              ),
            },
            {
              id: "attempts",
              icon: RefreshCwIcon,
              label: t`Tries in all`,
              value: (
                <NumberField
                  aria-label={t`Tries in all`}
                  max={5}
                  min={1}
                  onValueChange={(next) => {
                    rule.setTries(next ?? 1);
                  }}
                  size="sm"
                  value={rule.tries}
                />
              ),
            },
          ]}
          orientation="horizontal"
        />
        <SidePanelSection flat title={t`The wait between tries`}>
          <ToggleGroup
            fullWidth
            aria-label={t`The wait between tries`}
            onValueChange={(next) => {
              const [value] = next;
              const picked = rule.growths.find((each) => each.value === value);
              if (picked !== undefined) {
                rule.setGrowth(picked.value);
              }
            }}
            size="sm"
            value={[rule.growth]}
          >
            {rule.growths.map((each) => (
              <ToggleGroupItem key={each.value} value={each.value}>
                {each.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SidePanelSection>
        <SidePanelSection flat title={t`When Exact stays busy`}>
          <Stepper
            aria-label={t`When Exact stays busy`}
            orientation="vertical"
            steps={steps}
            value={steps.length - 1}
          />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** Health: the agent step's layout, for a step that tries again. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const rule = useTry();
  const tries = plural(rule.tries, { one: "# try", other: "# tries" });
  const lastRun: StepperStep[] = [
    { label: t`First try`, description: t`Exact is busy`, status: "error" },
    {
      label: t`Try again`,
      description: t`After 1 minute, booked`,
      status: "complete",
    },
  ];
  return (
    <HealthPanel
      line={t`Try · ${tries}`}
      mark={<IconTile icon={ShieldAlertIcon} />}
      name={t`Book it, and try again if Exact is busy`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 7 days, against the week before`}
          >
            <StatGroup aria-label={t`Last 7 days`} columns={2}>
              <Stat
                change="+8"
                label={t`Booked the first time`}
                value="44"
                variant="success"
              />
              <Stat
                change="+2"
                label={t`Booked on a retry`}
                value="5"
                variant="warning"
              />
              <Stat
                change={t`Same`}
                label={t`Still failed`}
                value="0"
                variant="default"
              />
              <Stat
                change={t`Same`}
                label={t`Tries per invoice`}
                value="1,1"
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Retries per day, last 7 days`}
              area
              size="lg"
              summary={t`None most days, 3 on Thursday when Exact was slow`}
              values={[0, 1, 0, 3, 0, 1, 0]}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Quick actions`}>
            <ItemGroup aria-label={t`Quick actions`}>
              <ActionRow
                icon={PlayIcon}
                title={t`Test with the last invoice`}
              />
              <ActionRow icon={HistoryIcon} title={t`Open the run log`} />
              <ActionRow
                icon={BellIcon}
                title={t`Tell me when it still fails`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="book_with_retry" />
              <Fact label={t`Tries again on`} value={t`Exact is busy`} />
              <Fact label={t`Changed`} value={t`Monday, by Sanne`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={<Badge size="sm" variant="success">{t`Done`}</Badge>}
            card={false}
            title={t`Run 316`}
          >
            <StatGroup aria-label={t`Run 316`} columns={3}>
              <Stat label={t`Tries`} value={t`2 of 3`} />
              <Stat label={t`Waited`} value={t`1 min`} />
              <Stat label={t`Entry`} value="VF-2290" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`How it went`}>
            <Stepper
              aria-label={t`How it went`}
              orientation="vertical"
              steps={lastRun}
              value={lastRun.length - 1}
            />
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`Trying again`}>
            <ItemGroup aria-label={t`Trying again`}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{t`Tries in all`}</ItemTitle>
                  <ItemDescription>{t`The first try counts as one`}</ItemDescription>
                </ItemContent>
                <ItemFooter>
                  <ToggleGroup
                    aria-label={t`Tries in all`}
                    fullWidth
                    onValueChange={(next) => {
                      const [value] = next;
                      if (value !== undefined) {
                        rule.setTries(Number(value));
                      }
                    }}
                    size="sm"
                    value={[String(rule.tries)]}
                  >
                    {["1", "2", "3", "4", "5"].map((each) => (
                      <ToggleGroupItem key={each} value={each}>
                        {each}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </ItemFooter>
              </Item>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{t`The wait between tries`}</ItemTitle>
                  <ItemDescription>{t`Starts at 1 minute`}</ItemDescription>
                </ItemContent>
                <ItemFooter>
                  <ToggleGroup
                    aria-label={t`The wait between tries`}
                    fullWidth
                    onValueChange={(next) => {
                      const [value] = next;
                      const picked = rule.growths.find(
                        (each) => each.value === value
                      );
                      if (picked !== undefined) {
                        rule.setGrowth(picked.value);
                      }
                    }}
                    size="sm"
                    value={[rule.growth]}
                  >
                    {rule.growths.map((each) => (
                      <ToggleGroupItem key={each.value} value={each.value}>
                        {each.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </ItemFooter>
              </Item>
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
          <SidePanelSection title={t`Tries`}>
            <ItemGroup aria-label={t`Tries`}>
              <Item size="sm">
                <ItemMedia>
                  <ExactMark size="sm" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t`Book the invoice in Exact`}</ItemTitle>
                </ItemContent>
              </Item>
            </ItemGroup>
            <SidePanelSectionAdd>{t`Add a step`}</SidePanelSectionAdd>
          </SidePanelSection>
          <SidePanelSection title={t`Tries again when`}>
            <ItemGroup aria-label={t`Tries again when`}>
              <Item
                onClick={() => {
                  // The studio opens nothing yet.
                }}
                size="sm"
              >
                <ItemMedia variant="icon">
                  <Icon icon={CircleAlertIcon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t`Exact is busy`}</ItemTitle>
                  <ItemDescription>{t`Any other failure stops the run`}</ItemDescription>
                </ItemContent>
              </Item>
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`If it still fails`}>
            <ItemGroup aria-label={t`If it still fails`}>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <Icon icon={MailIcon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t`Tell Finance in Outlook`}</ItemTitle>
                </ItemContent>
              </Item>
            </ItemGroup>
            <SidePanelSectionAdd>{t`Add a step`}</SidePanelSectionAdd>
          </SidePanelSection>
        </>
      }
      state={<Badge size="sm" variant="success">{t`Active`}</Badge>}
    />
  );
};

/** A's card: what it tries, and the retry as pills. */
const CardRule = () => {
  const { t } = useLingui();
  return (
    <StepCard
      subtitle={t`Try`}
      tile={<IconTile icon={ShieldAlertIcon} />}
      title={t`Book it, and try again if Exact is busy`}
    >
      <PillRow>
        <Pill lead={{ icon: RefreshCwIcon }}>{t`3 tries`}</Pill>
        <Pill lead={{ icon: ClockIcon }}>{t`Wait doubles`}</Pill>
      </PillRow>
    </StepCard>
  );
};

/** B's card: the two lanes, what it tries and what runs if it still fails. */
const CardLanes = () => {
  const { t } = useLingui();
  return (
    <StepCard
      status={{ word: t`Try 2 of 3`, tone: "warning" }}
      subtitle={t`Try`}
      tile={<IconTile icon={ShieldAlertIcon} />}
      title={t`Book it, and try again if Exact is busy`}
    >
      <PillRow>
        <Pill
          lead={{ icon: ArrowRightIcon }}
        >{t`Book the invoice in Exact`}</Pill>
      </PillRow>
      <PillRow>
        <Pill
          lead={{ icon: MailIcon }}
        >{t`If it still fails: tell Finance in Outlook`}</Pill>
      </PillRow>
    </StepCard>
  );
};

export const tryNode: NodeEntry = {
  id: "try",
  icon: ShieldAlertIcon,
  name: msg({
    message: "Try, and handle a failure",
    context: "a workflow step that retries steps and handles their failure",
  }),
  sdk: "today",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with its state, how often it needed a retry, what it tries and when, the last run's tries, and how it tries again.`,
      card: () => <CardRule />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Rows`,
      idea: msg`The steps tried, then the failure, the tries and the wait as rows, then the steps for when it still fails; the card shows the retry as pills.`,
      card: () => <CardRule />,
      panel: ({ onClose }) => <PanelRows onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Told as a run`,
      idea: msg`Set the tries and how the wait grows, and see the run as it would go when Exact stays busy, the waits as minutes.`,
      card: () => <CardLanes />,
      panel: ({ onClose }) => <PanelTimeline onClose={onClose} />,
    },
  ],
};
