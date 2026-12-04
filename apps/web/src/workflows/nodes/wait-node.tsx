import { Badge } from "@grasp-os/ui/components/badge";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import {
  CodeBlock,
  CodeBlockContent,
} from "@grasp-os/ui/components/code-block";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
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
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  AppWindowIcon,
  ArrowRightIcon,
  BellIcon,
  CalendarIcon,
  ClockIcon,
  HistoryIcon,
  HourglassIcon,
  Icon,
  ListIcon,
  SplitIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { AppMark, apps } from "../canvas/app-mark.tsx";
import { Pill } from "../canvas/card-pill.tsx";
import { Choice } from "./choice.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, ExactMark, Fact, SwitchRow } from "./panel-parts.tsx";
import { PillRow, StepCard } from "./step-card.tsx";

// Two waits (concept/workflow-nodes only), the SDK's `wait` and
// `waitForEvent` steps, each its own entry:
//
// Wait: the run sleeps for a while (a number of minutes, hours, days or
// weeks) or until a moment an earlier step gives (the invoice's due date).
// Trivial, so one direction.
//
// Wait for something: the run sleeps until an app says something happened
// (Exact: the invoice is paid), only an event that matches when a field is
// given, and gives up after a while it must be told. Giving up is no
// failure: the run goes on another way. Two directions:
//
// A, Properties: from, what, which one and how long as rows; then the
//    two ways out as a quiet list.
// B, Two ways: the ways out lead, each with where it goes; the card
//    shows them at its foot.

const styles = stylex.create({
  row: { display: "flex", alignItems: "center", gap: space["2"] },
});

/** The panel's head for either wait. */
const Head = ({
  onClose,
  title,
  tile,
}: {
  onClose: () => void;
  title: string;
  tile: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      icon={tile}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={title}
    />
  );
};

/** Wait: a while or a moment, chosen, then its one setting. */
const PanelWait = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const [how, setHow] = useState("for");
  const units = [
    { value: "minute", label: t`Minutes` },
    { value: "hour", label: t`Hours` },
    { value: "day", label: t`Days` },
    { value: "week", label: t`Weeks` },
  ];
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head
        onClose={onClose}
        tile={<IconTile icon={ClockIcon} />}
        title={t`Wait two days`}
      />
      <SidePanelContent>
        <SidePanelSection flat title={t`Waits`}>
          <ToggleGroup
            fullWidth
            aria-label={t`Waits`}
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                setHow(value);
              }
            }}
            size="sm"
            value={[how]}
          >
            <ToggleGroupItem value="for">{t`A while`}</ToggleGroupItem>
            <ToggleGroupItem value="until">{t`Until a moment`}</ToggleGroupItem>
          </ToggleGroup>
          {how === "for" ? (
            <span {...stylex.props(styles.row)}>
              <NumberField
                aria-label={t`How long`}
                defaultValue={2}
                min={1}
                size="sm"
              />
              <Choice items={units} label={t`Unit`} start="day" />
            </span>
          ) : (
            <Choice
              items={[
                { value: "due", label: t`The invoice's due date` },
                { value: "monday", label: t`Next Monday, 9:00` },
              ]}
              label={t`Until`}
              start="due"
            />
          )}
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** The runs a wait holds now, each with when it goes on. */
const useWaiting = () => {
  const { t } = useLingui();
  return [
    { id: "318", file: "factuur-0409.pdf", when: t`Wednesday, 09:12` },
    { id: "319", file: "factuur-0410.pdf", when: t`Wednesday, 11:40` },
    { id: "320", file: "factuur-0411.pdf", when: t`Thursday, 08:05` },
    { id: "321", file: "factuur-0412.pdf", when: t`Thursday, 14:30` },
  ];
};

/** The runs that wait, as rows: the run, its invoice, when it goes on. */
const WaitingRows = () => {
  const { t } = useLingui();
  const waiting = useWaiting();
  return (
    <ItemGroup aria-label={t`Runs that wait now`}>
      {waiting.map((run) => (
        <Item key={run.id} size="sm">
          <ItemContent>
            <ItemTitle>{t`Run ${run.id}`}</ItemTitle>
            <ItemDescription>{run.file}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Text as="span" color="muted" size="sm">
              {run.when}
            </Text>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
};

/** Wait's Health: the agent step's layout, for a step that sleeps. */
const PanelWaitHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const [how, setHow] = useState("for");
  const units = [
    { value: "minute", label: t`Minutes` },
    { value: "hour", label: t`Hours` },
    { value: "day", label: t`Days` },
    { value: "week", label: t`Weeks` },
  ];
  const count = useWaiting().length;
  return (
    <HealthPanel
      line={t`Wait · two days`}
      mark={<IconTile icon={ClockIcon} />}
      name={t`Wait two days`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 7 days, against the week before`}
          >
            <StatGroup aria-label={t`Last 7 days`} columns={2}>
              <Stat
                change={t`Same`}
                label={t`Waiting now`}
                value={String(count)}
                variant="default"
              />
              <Stat
                change="+3"
                label={t`Went on`}
                value="17"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Waited`}
                value={t`2 days`}
                variant="default"
              />
              <Stat
                change={t`Same`}
                label={t`Cut short`}
                value="0"
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Runs waiting, last 7 days`}
              area
              size="lg"
              summary={t`Between 2 and 6 runs at a time`}
              values={[3, 5, 6, 4, 2, 3, 4]}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Quick actions`}>
            <ItemGroup aria-label={t`Quick actions`}>
              <ActionRow icon={ListIcon} title={t`See the runs that wait`} />
              <ActionRow icon={HistoryIcon} title={t`Open the run log`} />
              <ActionRow icon={BellIcon} title={t`Tell me when one goes on`} />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="wait_two_days" />
              <Fact label={t`Goes on`} value={t`At the same time of day`} />
              <Fact label={t`Changed`} value={t`Monday, by Sanne`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={<Badge size="sm" variant="info">{t`Waiting`}</Badge>}
            card={false}
            title={t`Run 318`}
          >
            <StatGroup aria-label={t`Run 318`} columns={3}>
              <Stat label={t`Started`} value={t`Monday`} />
              <Stat label={t`Goes on`} value={t`Wednesday`} />
              <Stat label={t`Left`} value={t`1 day`} />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Runs that wait now`}>
            <WaitingRows />
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`Counting`}>
            <ItemGroup aria-label={t`Counting`}>
              <SwitchRow
                line={t`Weekends and holidays do not count`}
                start
                title={t`Working days only`}
              />
              <SwitchRow
                line={t`Finance gets a note when a run goes on`}
                start={false}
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
        <SidePanelSection card={false} title={t`Waits`}>
          <ToggleGroup
            aria-label={t`Waits`}
            fullWidth
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                setHow(value);
              }
            }}
            size="sm"
            value={[how]}
          >
            <ToggleGroupItem value="for">{t`A while`}</ToggleGroupItem>
            <ToggleGroupItem value="until">{t`Until a moment`}</ToggleGroupItem>
          </ToggleGroup>
          {how === "for" ? (
            <span {...stylex.props(styles.row)}>
              <NumberField
                aria-label={t`How long`}
                defaultValue={2}
                min={1}
                size="sm"
              />
              <Choice items={units} label={t`Unit`} start="day" />
            </span>
          ) : (
            <Choice
              items={[
                { value: "due", label: t`The invoice's due date` },
                { value: "monday", label: t`Next Monday, 9:00` },
              ]}
              label={t`Until`}
              start="due"
            />
          )}
        </SidePanelSection>
      }
      state={<Badge size="sm" variant="info">{t`${count} waiting`}</Badge>}
    />
  );
};

/** Wait's card: short, named by how long. */
const CardWait = () => {
  const { t } = useLingui();
  return (
    <StepCard
      subtitle={t`Wait`}
      tile={<IconTile icon={ClockIcon} />}
      title={t`Wait two days`}
    />
  );
};

export const waitNode: NodeEntry = {
  id: "wait",
  icon: ClockIcon,
  name: msg({
    message: "Wait",
    context: "a workflow step that waits a while",
  }),
  sdk: "today",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with how many runs wait, how long they waited, the wait as setup, the runs that wait now, and its settings.`,
      card: () => <CardWait />,
      panel: ({ onClose }) => <PanelWaitHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`A while or a moment`,
      idea: msg`Choose a while or a moment, then set just that one; the card is named by how long.`,
      card: () => <CardWait />,
      panel: ({ onClose }) => <PanelWait onClose={onClose} />,
    },
  ],
};

/** Wait for something: the sample settings, shared by both directions. */
const useEventWait = () => {
  const { t } = useLingui();
  const gives = [
    { value: "1d", label: t`1 day` },
    { value: "1w", label: t`1 week` },
    { value: "30d", label: t`30 days` },
    { value: "1y", label: t`1 year` },
  ];
  const ways = [
    {
      id: "happened",
      icon: ZapIcon,
      name: t`Paid`,
      to: t`Archive the invoice`,
    },
    {
      id: "gaveUp",
      icon: HourglassIcon,
      name: t`Not paid in 30 days`,
      to: t`Send a reminder in Outlook`,
    },
  ];
  return { gives, ways };
};

/** From, what, which one and how long, as rows. */
const EventRows = () => {
  const { t } = useLingui();
  const wait = useEventWait();
  return (
    <KeyValueList
      items={[
        {
          id: "from",
          icon: AppWindowIcon,
          label: t`From`,
          value: (
            <Choice
              items={[
                { value: "exact", label: "Exact" },
                { value: "outlook", label: "Outlook" },
              ]}
              label={t`From`}
              start="exact"
            />
          ),
        },
        {
          id: "event",
          icon: BellIcon,
          label: t`Waits until`,
          value: (
            <Choice
              items={[
                { value: "paid", label: t`An invoice is paid` },
                { value: "booked", label: t`An invoice is booked` },
              ]}
              label={t`Waits until`}
              start="paid"
            />
          ),
        },
        {
          id: "match",
          icon: SplitIcon,
          label: t`Only for invoice`,
          value: (
            <Input
              aria-label={t`Only for invoice`}
              defaultValue="factuur-0412"
              size="sm"
            />
          ),
        },
        {
          id: "timeout",
          icon: CalendarIcon,
          label: t`Gives up after`,
          value: (
            <Choice items={wait.gives} label={t`Gives up after`} start="30d" />
          ),
        },
      ]}
      orientation="horizontal"
    />
  );
};

/** The two ways out, each with where it goes. */
const Ways = () => {
  const { t } = useLingui();
  const wait = useEventWait();
  return (
    <ItemGroup aria-label={t`Ways out`}>
      {wait.ways.map((way) => (
        <Item key={way.id} size="xs" variant="outline">
          <ItemMedia variant="icon">
            <Icon icon={way.icon} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{way.name}</ItemTitle>
            <ItemDescription>{way.to}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Icon icon={ArrowRightIcon} />
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
};

/** A: the rows, then the two ways out. */
const PanelEventRows = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head
        onClose={onClose}
        tile={<IconTile icon={BellIcon} />}
        title={t`Wait until the invoice is paid`}
      />
      <SidePanelContent>
        <EventRows />
        <SidePanelSection flat title={t`Ways out`}>
          <Ways />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** B: the two ways out lead, then what it waits for. */
const PanelEventWays = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head
        onClose={onClose}
        tile={<IconTile icon={BellIcon} />}
        title={t`Wait until the invoice is paid`}
      />
      <SidePanelContent>
        <SidePanelSection flat title={t`Ways out`}>
          <Ways />
          <Text color="muted" size="sm">
            {t`Giving up is no failure: the run goes on the second way.`}
          </Text>
        </SidePanelSection>
        <SidePanelSection title={t`What it waits for`}>
          <EventRows />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** Wait for something's Health: the agent step's layout, for a step that listens. */
const PanelEventHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const wait = useEventWait();
  const [gives, setGives] = useState(["30d"]);
  const listens = `{
  "app": "exact",
  "event": "invoice.paid",
  "invoice": "factuur-0397"
}`;
  return (
    <HealthPanel
      line={t`Wait for · Exact`}
      mark={<ExactMark size="default" />}
      name={t`Wait until the invoice is paid`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 30 days, against the month before`}
          >
            <StatGroup aria-label={t`Last 30 days`} columns={2}>
              <Stat
                change="+4"
                label={t`Paid in time`}
                value="21"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Not paid in time`}
                value="2"
                variant="default"
              />
              <Stat
                change="−2"
                label={t`Days to be paid`}
                value="9"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Waiting now`}
                value="3"
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Days to be paid, last 12 invoices`}
              area
              size="lg"
              summary={t`Down from 14 days to about 9`}
              values={[14, 12, 13, 11, 12, 10, 11, 9, 10, 9, 8, 9]}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Quick actions`}>
            <ItemGroup aria-label={t`Quick actions`}>
              <ActionRow icon={ListIcon} title={t`See the runs that wait`} />
              <ActionRow icon={HistoryIcon} title={t`Open the run log`} />
              <ActionRow
                icon={BellIcon}
                title={t`Tell me when one is not paid`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="wait_paid" />
              <Fact
                label={t`Listens to`}
                value={t`Exact, an invoice is paid`}
              />
              <Fact label={t`Changed`} value={t`Last week, by Joris`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={<Badge size="sm" variant="info">{t`Waiting`}</Badge>}
            card={false}
            title={t`Run 317`}
          >
            <StatGroup aria-label={t`Run 317`} columns={3}>
              <Stat label={t`Waiting`} value={t`9 days`} />
              <Stat label={t`Gives up in`} value={t`21 days`} />
              <Stat label={t`Heard`} value="0" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`What it listens for`}>
            <CodeBlock language="json" size="sm">
              <CodeBlockContent>{listens}</CodeBlockContent>
            </CodeBlock>
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`Giving up`}>
            <ItemGroup aria-label={t`Giving up`}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{t`Gives up after`}</ItemTitle>
                  <ItemDescription>{t`Then the run goes on the second way`}</ItemDescription>
                </ItemContent>
                <ItemFooter>
                  <ToggleGroup
                    aria-label={t`Gives up after`}
                    fullWidth
                    onValueChange={(next) => {
                      if (next.length > 0) {
                        setGives(next);
                      }
                    }}
                    size="sm"
                    value={gives}
                  >
                    {wait.gives.map((each) => (
                      <ToggleGroupItem key={each.value} value={each.value}>
                        {each.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </ItemFooter>
              </Item>
              <SwitchRow
                line={t`Finance hears three days before`}
                start
                title={t`Warn before giving up`}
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
          <SidePanelSection title={t`Waits until`}>
            <ItemGroup aria-label={t`Waits until`}>
              <Item
                onClick={() => {
                  // The studio opens nothing yet.
                }}
                size="sm"
              >
                <ItemMedia>
                  <ExactMark size="sm" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t`An invoice is paid`}</ItemTitle>
                  <ItemDescription>{t`Exact · the Finance administration`}</ItemDescription>
                </ItemContent>
              </Item>
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`Only for invoice`}>
            <Input
              aria-label={t`Only for invoice`}
              defaultValue="factuur-0412"
            />
          </SidePanelSection>
          <SidePanelSection title={t`Ways out`}>
            <ItemGroup aria-label={t`Ways out`}>
              {wait.ways.map((way) => (
                <Item key={way.id} size="sm">
                  <ItemMedia variant="icon">
                    <Icon icon={way.icon} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{way.name}</ItemTitle>
                    <ItemDescription>{way.to}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Icon icon={ArrowRightIcon} />
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      state={<Badge size="sm" variant="info">{t`3 waiting`}</Badge>}
    />
  );
};

/** A's card: the app's mark, and how long it waits at most. */
const CardEventMark = () => {
  const { t } = useLingui();
  return (
    <StepCard
      status={{ word: t`Up to 30 days`, tone: "default" }}
      subtitle="Exact"
      tile={<AppMark app={apps.exact} size="lg" />}
      title={t`Wait until the invoice is paid`}
    />
  );
};

/** B's card: the two ways out at its foot. */
const CardEventWays = () => {
  const { t } = useLingui();
  const wait = useEventWait();
  return (
    <StepCard
      subtitle={t`Wait for`}
      tile={<IconTile icon={BellIcon} />}
      title={t`Wait until the invoice is paid`}
    >
      <PillRow>
        {wait.ways.map((way) => (
          <Pill key={way.id} lead={{ icon: way.icon }}>
            {way.name}
          </Pill>
        ))}
      </PillRow>
    </StepCard>
  );
};

export const waitForEventNode: NodeEntry = {
  id: "wait-for",
  icon: BellIcon,
  name: msg({
    message: "Wait for something",
    context: "a workflow step that waits until an app says something happened",
  }),
  sdk: "today",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with how many runs wait, how quickly invoices are paid, what it listens for and its two ways out, the run that waits, and its settings.`,
      card: () => <CardEventMark />,
      panel: ({ onClose }) => <PanelEventHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Properties`,
      idea: msg`From, what, which one and how long as rows, then the two ways out; the card carries the app's mark and the longest wait.`,
      card: () => <CardEventMark />,
      panel: ({ onClose }) => <PanelEventRows onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Two ways`,
      idea: msg`The two ways out lead, each with where it goes, since giving up is a normal ending; the card shows both.`,
      card: () => <CardEventWays />,
      panel: ({ onClose }) => <PanelEventWays onClose={onClose} />,
    },
  ],
};
