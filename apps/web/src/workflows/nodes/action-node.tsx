import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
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
  ItemDetail,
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
  ClockIcon,
  FileIcon,
  HashIcon,
  HistoryIcon,
  Icon,
  PlayIcon,
  SparklesIcon,
  SplitIcon,
  TypeIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { AppMark, apps } from "../canvas/app-mark.tsx";
import { Pill } from "../canvas/card-pill.tsx";
import { Choice } from "./choice.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, ExactMark, Fact, SwitchRow } from "./panel-parts.tsx";
import { PillRow, StepCard } from "./step-card.tsx";

// Action in an app (concept/workflow-nodes only): the SDK's `call` step.
// It does one thing in one place: an action of a connected app, a file in
// the company's files, a read from the Brain, or a function of an App.
// What it sends is its arguments, each a value or taken from an earlier
// step. It may run only when something holds, and give up after a while.
// Two directions:
//
// A, Properties: where, what, when and how long as rows, then what it
//    sends as rows; the card names the app by its mark.
// B, Where first: the four places as a choice, then what it sends as
//    fields to fill; the card reads as a sentence.

/** What one argument holds: a name, an icon for its kind, and its value. */
interface Arg {
  id: string;
  icon: IconData;
  name: string;
  value: string;
  /** Where the value comes from, when an earlier step gives it. */
  from?: string;
}

/** The step's sample settings, shared by both directions. */
const useAction = () => {
  const { t } = useLingui();
  const [where, setWhere] = useState("app");
  const args: readonly Arg[] = [
    {
      id: "supplier",
      icon: TypeIcon,
      name: t`Supplier`,
      value: "Drukkerij Delta",
      from: t`From the email`,
    },
    {
      id: "amount",
      icon: HashIcon,
      name: t`Amount`,
      value: "€ 1.240,00",
      from: t`From the invoice`,
    },
    {
      id: "file",
      icon: FileIcon,
      name: t`Invoice`,
      value: "factuur-0412.pdf",
      from: t`From the email`,
    },
    {
      id: "ledger",
      icon: HashIcon,
      name: t`Ledger account`,
      value: "4300",
    },
  ];
  const places = [
    {
      value: "app",
      label: t`In an app`,
      icon: AppWindowIcon,
      hint: t`Do something in Exact, Outlook or another connected app.`,
    },
    {
      value: "files",
      label: t`In the files`,
      icon: FileIcon,
      hint: t`Read, save, list or delete a file in the company's files.`,
    },
    {
      value: "brain",
      label: t`In the Brain`,
      icon: SparklesIcon,
      hint: t`Look something up in what the company knows.`,
    },
    {
      value: "function",
      label: t`In an App`,
      icon: PlayIcon,
      hint: t`Run a function one of the company's Apps offers.`,
    },
  ];
  return { where, setWhere, args, places };
};

/** The panel's head: Exact's mark and the step's name. */
const Head = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      actions={
        <Button size="sm" variant="outline">
          <Icon icon={PlayIcon} />
          {t({ message: "Test", context: "run a workflow step once" })}
        </Button>
      }
      icon={<AppMark app={apps.exact} size="lg" />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`Book the invoice in Exact`}
    />
  );
};

/** The time choices the step may wait for an answer. */
const useTimeouts = () => {
  const { t } = useLingui();
  return [
    { value: "none", label: t`As long as it takes` },
    { value: "1m", label: t`1 minute` },
    { value: "5m", label: t`5 minutes` },
    { value: "1h", label: t`1 hour` },
  ];
};

/** A: the settings as rows, then what it sends as rows. */
const PanelRows = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const action = useAction();
  const timeouts = useTimeouts();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <KeyValueList
          items={[
            {
              id: "app",
              icon: AppWindowIcon,
              label: t`App`,
              value: (
                <Choice
                  items={[
                    { value: "exact", label: "Exact" },
                    { value: "outlook", label: "Outlook" },
                  ]}
                  label={t`App`}
                  start="exact"
                />
              ),
            },
            {
              id: "action",
              icon: ArrowRightIcon,
              label: t`Action`,
              value: (
                <Choice
                  items={[
                    { value: "book", label: t`Book a purchase invoice` },
                    { value: "find", label: t`Find a supplier` },
                    { value: "pay", label: t`Mark an invoice as paid` },
                  ]}
                  label={t`Action`}
                  start="book"
                />
              ),
            },
            {
              id: "when",
              icon: SplitIcon,
              label: t`Only when`,
              value: (
                <Input
                  aria-label={t`Only when`}
                  defaultValue={t`The supplier is known`}
                  size="sm"
                />
              ),
            },
            {
              id: "timeout",
              icon: ClockIcon,
              label: t`Gives up after`,
              value: (
                <Choice items={timeouts} label={t`Gives up after`} start="5m" />
              ),
            },
          ]}
          orientation="horizontal"
        />
        <SidePanelSection title={t`What it sends`}>
          <KeyValueList
            items={action.args.map((arg) => ({
              id: arg.id,
              icon: arg.icon,
              label: arg.name,
              value: arg.value,
              detail: arg.from,
            }))}
            orientation="horizontal"
          />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** B: where first, as a choice; then what it sends as fields to fill. */
const PanelPlaces = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const action = useAction();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection flat title={t`Where`}>
          <ItemGroup aria-label={t`Where`}>
            {action.places.map((place) => (
              <Item
                active={action.where === place.value}
                key={place.value}
                onClick={() => {
                  action.setWhere(place.value);
                }}
                size="sm"
                variant="outline"
              >
                <ItemMedia variant="icon">
                  <Icon icon={place.icon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{place.label}</ItemTitle>
                  <ItemDescription>{place.hint}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </SidePanelSection>
        <SidePanelSection flat title={t`What it sends`}>
          <ItemGroup aria-label={t`What it sends`}>
            {action.args.map((arg) => (
              <Item key={arg.id} size="xs">
                <ItemMedia>
                  <Icon icon={arg.icon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{arg.name}</ItemTitle>
                  <Input
                    aria-label={arg.name}
                    defaultValue={arg.value}
                    size="sm"
                  />
                </ItemContent>
                {arg.from === undefined ? null : (
                  <ItemDetail>{arg.from}</ItemDetail>
                )}
              </Item>
            ))}
          </ItemGroup>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** Health: the agent step's layout, for a step that does one thing in an app. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const action = useAction();
  const [limit, setLimit] = useState(["5m"]);
  const sent = `{
  "supplier": "Drukkerij Delta",
  "amount": 1240.00,
  "invoice": "factuur-0412.pdf",
  "ledgerAccount": "4300"
}`;
  const back = `{
  "entry": "VF-2291",
  "status": "booked"
}`;
  return (
    <HealthPanel
      line={t`Action · Exact`}
      mark={<ExactMark size="default" />}
      name={t`Book the invoice in Exact`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 7 days, against the week before`}
          >
            <StatGroup aria-label={t`Last 7 days`} columns={2}>
              <Stat
                change="+9"
                label={t`Invoices booked`}
                value="46"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Takes`}
                value="250 ms"
                variant="default"
              />
              <Stat
                change="+1"
                label={t`Refused by Exact`}
                value="1"
                variant="warning"
              />
              <Stat
                change={t`Same`}
                label={t`Gave up`}
                value="0"
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Invoices booked per day, last 7 days`}
              area
              size="lg"
              summary={t`Between 4 and 9 a day, most on Monday`}
              values={[9, 6, 7, 5, 8, 4, 7]}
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
                title={t`Tell me when Exact refuses one`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="book_invoice" />
              <Fact label={t`Action`} value={t`Book a purchase invoice`} />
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
            title={t`Run 319, just now`}
          >
            <StatGroup aria-label={t`Run 319, just now`} columns={3}>
              <Stat label={t`Took`} value="250 ms" />
              <Stat label={t`Tries`} value="1" />
              <Stat label={t`Entry`} value="VF-2291" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`What it sent`}>
            <CodeBlock language="json" size="sm">
              <CodeBlockContent>{sent}</CodeBlockContent>
            </CodeBlock>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`What Exact answered`}>
            <CodeBlock language="json" size="sm">
              <CodeBlockContent>{back}</CodeBlockContent>
            </CodeBlock>
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`When it fails`}>
            <ItemGroup aria-label={t`When it fails`}>
              <SwitchRow
                line={t`Up to 3 times, the wait doubling each time`}
                start
                title={t`Try again`}
              />
              <SwitchRow
                line={t`Finance gets a note in their Inbox`}
                start
                title={t`Tell someone`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Time`}>
            <ItemGroup aria-label={t`Time`}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{t`Gives up after`}</ItemTitle>
                  <ItemDescription>{t`When Exact does not answer`}</ItemDescription>
                </ItemContent>
                <ItemFooter>
                  <ToggleGroup
                    aria-label={t`Gives up after`}
                    fullWidth
                    onValueChange={(next) => {
                      if (next.length > 0) {
                        setLimit(next);
                      }
                    }}
                    size="sm"
                    value={limit}
                  >
                    <ToggleGroupItem value="1m">{t`1 min`}</ToggleGroupItem>
                    <ToggleGroupItem value="5m">{t`5 min`}</ToggleGroupItem>
                    <ToggleGroupItem value="1h">{t`1 h`}</ToggleGroupItem>
                  </ToggleGroup>
                </ItemFooter>
              </Item>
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
          <SidePanelSection title={t`Does`}>
            <ItemGroup aria-label={t`Does`}>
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
                  <ItemTitle>{t`Book a purchase invoice`}</ItemTitle>
                  <ItemDescription>{t`Exact · the Finance administration`}</ItemDescription>
                </ItemContent>
              </Item>
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`What it sends`}>
            <ItemGroup aria-label={t`What it sends`}>
              {action.args.map((arg) => (
                <Item key={arg.id} size="sm">
                  <ItemMedia>
                    <Icon icon={arg.icon} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{arg.name}</ItemTitle>
                    <ItemDescription>
                      {arg.from ?? t`Always this`}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Text as="span" color="muted" size="sm">
                      {arg.value}
                    </Text>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`Only when`}>
            <Input
              aria-label={t`Only when`}
              defaultValue={t`The supplier is known`}
            />
          </SidePanelSection>
        </>
      }
      state={<Badge size="sm" variant="success">{t`Active`}</Badge>}
    />
  );
};

/** A's card: the app's mark, the action, and what it sends as pills. */
const CardMark = () => {
  const { t } = useLingui();
  const action = useAction();
  return (
    <StepCard
      subtitle="Exact"
      tile={<AppMark app={apps.exact} size="lg" />}
      title={t`Book the invoice in Exact`}
    >
      <PillRow>
        {action.args.slice(0, 3).map((arg) => (
          <Pill key={arg.id} lead={{ icon: arg.icon }}>
            {arg.value}
          </Pill>
        ))}
      </PillRow>
    </StepCard>
  );
};

/** B's card: the step said as a sentence, with how long it may take. */
const CardSentence = () => {
  const { t } = useLingui();
  return (
    <StepCard
      status={{ word: t`Up to 5 minutes`, tone: "default" }}
      subtitle={t`Action`}
      tile={<IconTile icon={ArrowRightIcon} />}
      title={t`Book the invoice in Exact`}
    >
      <Text size="sm">
        {t`Books factuur-0412.pdf from Drukkerij Delta, € 1.240,00, on ledger account 4300.`}
      </Text>
    </StepCard>
  );
};

export const actionNode: NodeEntry = {
  id: "action",
  icon: ArrowRightIcon,
  name: msg({
    message: "Action in an app",
    context: "a workflow step that does one thing in an app",
  }),
  sdk: "today",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with its state, how it has gone, what it does and sends, the last run's call, and its settings.`,
      card: () => <CardMark />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Properties`,
      idea: msg`App, action, when and how long as rows, then what it sends as rows; the card carries the app's mark and the values it sends.`,
      card: () => <CardMark />,
      panel: ({ onClose }) => <PanelRows onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Where first`,
      idea: msg`Pick the place first (an app, the files, the Brain or an App), then fill what it sends; the card says the step in one sentence.`,
      card: () => <CardSentence />,
      panel: ({ onClose }) => <PanelPlaces onClose={onClose} />,
    },
  ],
};
