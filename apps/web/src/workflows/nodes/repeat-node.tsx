import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
  SidePanelSectionAdd,
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowRightIcon,
  BellIcon,
  HistoryIcon,
  Icon,
  ListIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  SplitIcon,
} from "@grasp-os/ui/lib/icons";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { Choice } from "./choice.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, Fact, SwitchRow } from "./panel-parts.tsx";
import { StepCard } from "./step-card.tsx";

// Repeat for each (concept/workflow-nodes only): the SDK's `forEach` step.
// It runs the steps inside it once for each item of a list (the lines of
// an invoice), one at a time and in order, and may stop early when a test
// no longer holds. A run has a ceiling of steps in all, so a long list
// with many steps inside can reach it. Two directions:
//
// A, Container: the list and the early stop as rows, the steps inside as
//    a list; the card holds the steps inside.
// B, With the last run: the same settings, then each item of the last run
//    with how it went; the card counts how far a run got.

/** The step's sample settings, shared by both directions. */
const useRepeat = () => {
  const { t } = useLingui();
  const lists = [
    { value: "lines", label: t`The lines on the invoice` },
    { value: "files", label: t`The attachments of the email` },
  ];
  const inside = [
    { id: "check", name: t`Check the line against the order` },
    { id: "book", name: t`Book the line in Exact` },
  ];
  const lines = [
    { id: "1", name: t`Flyers A5, 2.000`, state: "done" },
    { id: "2", name: t`Posters A2, 50`, state: "done" },
    { id: "3", name: t`Delivery`, state: "running" },
    { id: "4", name: t`Design hours`, state: "waiting" },
  ] as const;
  return { lists, inside, lines };
};

/** The panel's head: the step's tile and its name. */
const Head = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      icon={<IconTile icon={RepeatIcon} />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`For each invoice line`}
    />
  );
};

/** The list and the early stop, as rows. */
const Settings = () => {
  const { t } = useLingui();
  const repeat = useRepeat();
  return (
    <KeyValueList
      items={[
        {
          id: "items",
          icon: ListIcon,
          label: t`For each of`,
          value: (
            <Choice items={repeat.lists} label={t`For each of`} start="lines" />
          ),
        },
        {
          id: "while",
          icon: SplitIcon,
          label: t`Stops when`,
          value: (
            <Input
              aria-label={t`Stops when`}
              placeholder={t`Never, it does them all`}
              size="sm"
            />
          ),
        },
      ]}
      orientation="horizontal"
    />
  );
};

/** A: the settings, then the steps inside as a list. */
const PanelContainer = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const repeat = useRepeat();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <Settings />
        <SidePanelSection
          action={
            <Button size="xs" variant="ghost">
              <Icon icon={PlusIcon} />
              {t`Add a step`}
            </Button>
          }
          flat
          title={t`For each line`}
        >
          <ItemGroup aria-label={t`For each line`}>
            {repeat.inside.map((step) => (
              <Item key={step.id} size="xs" variant="outline">
                <ItemMedia variant="icon">
                  <Icon icon={ArrowRightIcon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{step.name}</ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
          <Text color="muted" size="sm">
            {t`One line at a time, in order.`}
          </Text>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** B: the settings, then each line of the last run and how it went. */
const PanelLastRun = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const repeat = useRepeat();
  const word = {
    done: t({ message: "Done", context: "how a run ended" }),
    running: t`Running`,
    waiting: t`Next`,
  };
  const tone = {
    done: "success",
    running: "info",
    waiting: "secondary",
  } as const;
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <Settings />
        <SidePanelSection flat title={t`In the last run`}>
          <ItemGroup aria-label={t`In the last run`}>
            {repeat.lines.map((line) => (
              <Item key={line.id} size="xs">
                <ItemContent>
                  <ItemTitle>{line.name}</ItemTitle>
                  {line.state === "running" ? (
                    <ItemDescription>{t`Book the line in Exact`}</ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  <Badge size="sm" variant={tone[line.state]}>
                    {word[line.state]}
                  </Badge>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** Health: the agent step's layout, for a step that repeats steps. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const repeat = useRepeat();
  const word = {
    done: t({ message: "Done", context: "how a run ended" }),
    running: t`Running`,
    waiting: t`Next`,
  };
  const tone = {
    done: "success",
    running: "info",
    waiting: "secondary",
  } as const;
  const took = { "1": "3 s", "2": "3 s", "3": "", "4": "" } as const;
  const done = repeat.lines.filter((line) => line.state === "done").length;
  const all = repeat.lines.length;
  return (
    <HealthPanel
      line={t`Repeat · ${all} lines`}
      mark={<IconTile icon={RepeatIcon} />}
      name={t`For each invoice line`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 7 days, against the week before`}
          >
            <StatGroup aria-label={t`Last 7 days`} columns={2}>
              <Stat
                change="+40"
                label={t`Lines done`}
                value="214"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Lines per invoice`}
                value="4,7"
                variant="default"
              />
              <Stat
                change={t`Same`}
                label={t`Most lines`}
                value="12"
                variant="default"
              />
              <Stat
                change="+1"
                label={t`Lines skipped`}
                value="2"
                variant="warning"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Lines done per day, last 7 days`}
              area
              size="lg"
              summary={t`Between 22 and 41 a day`}
              values={[38, 30, 33, 22, 41, 26, 24]}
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
                title={t`Tell me when a line is skipped`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="each_line" />
              <Fact
                label={t`Goes through them`}
                value={t`One at a time, in order`}
              />
              <Fact label={t`Changed`} value={t`Monday, by Sanne`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={<Badge size="sm" variant="info">{t`Running`}</Badge>}
            card={false}
            title={t`Run 320`}
          >
            <StatGroup aria-label={t`Run 320`} columns={3}>
              <Stat label={t`Lines`} value={t`${done} of ${all}`} />
              <Stat label={t`So far`} value="6 s" />
              <Stat label={t`Skipped`} value="0" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Each line`}>
            <ItemGroup aria-label={t`Each line`}>
              {repeat.lines.map((line) => (
                <Item key={line.id} size="sm">
                  <ItemContent>
                    <ItemTitle>{line.name}</ItemTitle>
                    {line.state === "running" ? (
                      <ItemDescription>{t`Book the line in Exact`}</ItemDescription>
                    ) : null}
                    {line.state === "done" ? (
                      <ItemDescription>{took[line.id]}</ItemDescription>
                    ) : null}
                  </ItemContent>
                  <ItemActions>
                    <Badge size="sm" variant={tone[line.state]}>
                      {word[line.state]}
                    </Badge>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`When a line fails`}>
            <ItemGroup aria-label={t`When a line fails`}>
              <SwitchRow
                line={t`The other lines still run`}
                start
                title={t`Skip the line`}
              />
              <SwitchRow
                line={t`Finance gets a note in their Inbox`}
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
          <SidePanelSection title={t`For each of`}>
            <ItemGroup aria-label={t`For each of`}>
              <Item
                onClick={() => {
                  // The studio opens nothing yet.
                }}
                size="sm"
              >
                <ItemMedia variant="icon">
                  <Icon icon={ListIcon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t`The lines on the invoice`}</ItemTitle>
                  <ItemDescription>{t`From Read the invoice`}</ItemDescription>
                </ItemContent>
              </Item>
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`For each line`}>
            <ItemGroup aria-label={t`For each line`}>
              {repeat.inside.map((step) => (
                <Item key={step.id} size="sm">
                  <ItemMedia variant="icon">
                    <Icon icon={ArrowRightIcon} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{step.name}</ItemTitle>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
            <SidePanelSectionAdd>{t`Add a step`}</SidePanelSectionAdd>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`Stops when`}>
            <Input
              aria-label={t`Stops when`}
              placeholder={t`Never, it does them all`}
            />
          </SidePanelSection>
        </>
      }
      state={<Badge size="sm" variant="success">{t`Active`}</Badge>}
    />
  );
};

/** A's card: the steps inside, in the inset. */
const CardContainer = () => {
  const { t } = useLingui();
  const repeat = useRepeat();
  return (
    <StepCard
      subtitle={t`Repeat`}
      tile={<IconTile icon={RepeatIcon} />}
      title={t`For each invoice line`}
    >
      {repeat.inside.map((step) => (
        <Text key={step.id} size="sm">
          {step.name}
        </Text>
      ))}
    </StepCard>
  );
};

/** B's card, as a run goes: how far it got. */
const CardProgress = () => {
  const { t } = useLingui();
  const repeat = useRepeat();
  const done = repeat.lines.filter((line) => line.state === "done").length;
  const all = repeat.lines.length;
  return (
    <StepCard
      status={{ word: t`${done} of ${all}`, tone: "info" }}
      subtitle={plural(all, {
        one: "# invoice line",
        other: "# invoice lines",
      })}
      tile={<IconTile icon={RepeatIcon} />}
      title={t`For each invoice line`}
    />
  );
};

export const repeatNode: NodeEntry = {
  id: "repeat",
  icon: RepeatIcon,
  name: msg({
    message: "Repeat for each",
    context: "a workflow step that repeats steps for each item of a list",
  }),
  sdk: "today",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with its state, how many lines it went through, the list and the steps inside, each line of the run, and its settings.`,
      card: () => <CardContainer />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Container`,
      idea: msg`The list and when to stop as rows, the steps inside as a list; the card holds the steps inside it.`,
      card: () => <CardContainer />,
      panel: ({ onClose }) => <PanelContainer onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`With the last run`,
      idea: msg`The same rows, then each line of the last run and how it went; the card counts how far a run got.`,
      card: () => <CardProgress />,
      panel: ({ onClose }) => <PanelLastRun onClose={onClose} />,
    },
  ],
};
