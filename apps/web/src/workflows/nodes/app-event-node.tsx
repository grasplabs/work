import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import {
  CodeBlock,
  CodeBlockContent,
} from "@grasp-os/ui/components/code-block";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  AppWindowIcon,
  BellIcon,
  CalendarIcon,
  FileIcon,
  HashIcon,
  HistoryIcon,
  Icon,
  ListIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  TypeIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { AppMark, apps } from "../canvas/app-mark.tsx";
import { Pill } from "../canvas/card-pill.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, ExactMark, Fact, SwitchRow } from "./panel-parts.tsx";
import { PillRow, StepCard } from "./step-card.tsx";

// When something happens in an app (concept/workflow-nodes only; the SDK
// starts a workflow by hand, on a schedule, by email or by webhook, not
// yet on an app's own event): a start that listens to one app for one
// kind of event, only when a rule holds, and passes the event's fields on
// to the first step. Two directions:
//
// A, Properties: Linear's rows. App, event, only when, what it passes
//    on, live or not, the last event: each opens in place.
// B, Status first: whether it is live leads the panel, with the one way
//    to change that; then the event, the rule, and what it passes on as
//    the last real event filled it, so the fields are never abstract.
//
// The card may show the app's own logo; the panel's lists plain icons.

const styles = stylex.create({
  pickers: { display: "flex", flexDirection: "column", gap: space["2"] },
});

/** A field the event passes on: its name, its kind, and the last value. */
interface Field {
  id: string;
  icon: IconData;
  name: string;
  kind: string;
  last: string;
}

/** The start as the invoice workflow has it: the state both directions share. */
const useStart = () => {
  const { t, i18n } = useLingui();
  const euro = (amount: number) =>
    new Intl.NumberFormat(i18n.locale, {
      style: "currency",
      currency: "EUR",
      maximumFractionDigits: 0,
    }).format(amount);
  const total = new Intl.NumberFormat(i18n.locale, {
    style: "currency",
    currency: "EUR",
  }).format(1240);
  const day = new Intl.DateTimeFormat(i18n.locale, {
    day: "numeric",
    month: "long",
  }).format(new Date(2026, 10, 12));
  const limit = euro(1000);
  const [app, setApp] = useState("exact");
  const [event, setEvent] = useState("booked");
  const [rule, setRule] = useState(t`The amount is over ${limit}.`);
  const appItems = [
    { value: "exact", label: "Exact" },
    { value: "hubspot", label: "HubSpot" },
    { value: "sheets", label: "Google Sheets" },
    { value: "outlook", label: "Outlook" },
  ];
  const eventItems = [
    { value: "booked", label: t`A purchase invoice is booked` },
    { value: "paid", label: t`An invoice is paid` },
    { value: "supplier", label: t`A supplier is added` },
  ];
  const fields: Field[] = [
    {
      id: "supplier",
      icon: TypeIcon,
      name: t`Supplier`,
      kind: t({ message: "Text", context: "a kind of value" }),
      last: "Drukkerij Delta",
    },
    {
      id: "number",
      icon: TypeIcon,
      name: t`Invoice number`,
      kind: t({ message: "Text", context: "a kind of value" }),
      last: "0412",
    },
    {
      id: "amount",
      icon: HashIcon,
      name: t`Amount`,
      kind: t({ message: "Amount", context: "a kind of value" }),
      last: total,
    },
    {
      id: "date",
      icon: CalendarIcon,
      name: t`Invoice date`,
      kind: t({ message: "Date", context: "a kind of value" }),
      last: day,
    },
  ];
  const eventName =
    eventItems.find((each) => each.value === event)?.label ?? "";
  const appName = appItems.find((each) => each.value === app)?.label ?? "";
  return {
    app,
    setApp,
    event,
    setEvent,
    rule,
    setRule,
    appItems,
    eventItems,
    appName,
    eventName,
    fields,
    limit,
    total,
  };
};

type Start = ReturnType<typeof useStart>;

/** One picker: the app, or the event. */
const Picker = ({ start, which }: { start: Start; which: "app" | "event" }) => {
  const { t } = useLingui();
  const app = which === "app";
  return (
    <Select
      items={app ? start.appItems : start.eventItems}
      onValueChange={(next) => {
        if (next !== null) {
          (app ? start.setApp : start.setEvent)(next);
        }
      }}
      value={app ? start.app : start.event}
    >
      <SelectTrigger aria-label={app ? t`App` : t`Event`} size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/** The fields it passes on: name, the last value, and the kind. */
const Fields = ({
  fields,
  shown,
}: {
  fields: readonly Field[];
  shown: "kind" | "last";
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup aria-label={t`Fields`}>
      {fields.map((field) => (
        <Item key={field.id} size="xs">
          <ItemMedia>
            <Icon icon={field.icon} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{field.name}</ItemTitle>
            {shown === "last" ? (
              <ItemDescription>{field.last}</ItemDescription>
            ) : null}
          </ItemContent>
          <ItemDetail>{field.kind}</ItemDetail>
        </Item>
      ))}
    </ItemGroup>
  );
};

/** The panel's head: the start's tile and its name. */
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
      icon={<IconTile icon={ZapIcon} variant="gradient" />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`When an invoice is booked`}
    />
  );
};

/** A: one list of properties, each opening in place. */
const PanelProperties = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const start = useStart();
  const [live, setLive] = useState(true);
  return (
    <SidePanel aria-label={t`Start`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <KeyValueList
          items={[
            {
              id: "app",
              icon: AppWindowIcon,
              label: t`App`,
              value: start.appName,
              detail: <Picker start={start} which="app" />,
            },
            {
              id: "event",
              icon: ZapIcon,
              label: t`Event`,
              value: start.eventName,
              detail: <Picker start={start} which="event" />,
            },
            {
              id: "rule",
              icon: SlidersHorizontalIcon,
              label: t`Only when`,
              value: start.rule,
              detail: (
                <Textarea
                  aria-label={t`Only when`}
                  autoResize
                  onValueChange={(next) => {
                    start.setRule(next);
                  }}
                  rows={2}
                  value={start.rule}
                />
              ),
            },
            {
              id: "fields",
              icon: ListIcon,
              label: t`Passes on`,
              value: plural(start.fields.length, {
                one: "# field",
                other: "# fields",
              }),
              detail: <Fields fields={start.fields} shown="kind" />,
            },
            {
              id: "live",
              icon: PlayIcon,
              label: t`Live`,
              group: "status",
              value: (
                <Switch
                  aria-label={t`Live`}
                  checked={live}
                  onCheckedChange={setLive}
                />
              ),
            },
            {
              id: "last",
              icon: HistoryIcon,
              label: t`Last event`,
              group: "status",
              value: t`Today, 14:02`,
              detail: (
                <ItemGroup aria-label={t`Last events`}>
                  <Item size="xs">
                    <ItemMedia>
                      <Icon icon={FileIcon} />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>factuur-0412.pdf</ItemTitle>
                      <ItemDescription>Drukkerij Delta</ItemDescription>
                    </ItemContent>
                    <ItemDetail>{start.total}</ItemDetail>
                  </Item>
                </ItemGroup>
              ),
            },
          ]}
          orientation="horizontal"
        />
      </SidePanelContent>
    </SidePanel>
  );
};

/** B: whether it is live leads; then the event, the rule, and the last event's fields. */
const PanelStatus = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const start = useStart();
  const [live, setLive] = useState(false);
  const { appName } = start;
  return (
    <SidePanel aria-label={t`Start`} framed>
      <Head
        actions={
          live ? null : (
            <Button size="sm" variant="outline">
              <Icon icon={PlayIcon} />
              {t`Try with the last invoice`}
            </Button>
          )
        }
        onClose={onClose}
      />
      <SidePanelContent>
        {live ? (
          <Alert variant="success">
            <AlertTitle>{t`Live`}</AlertTitle>
            <AlertDescription>
              {t`Every purchase invoice ${appName} books starts a run, when the rule below holds.`}
            </AlertDescription>
            <AlertAction>
              <Button
                onClick={() => {
                  setLive(false);
                }}
                size="xs"
                variant="outline"
              >
                {t`Pause`}
              </Button>
            </AlertAction>
          </Alert>
        ) : (
          <Alert variant="warning">
            <AlertTitle>{t`Test only`}</AlertTitle>
            <AlertDescription>
              {t`Nothing starts a run by itself yet. Try it with the last invoice, then go live.`}
            </AlertDescription>
            <AlertAction>
              <Button
                onClick={() => {
                  setLive(true);
                }}
                size="xs"
                variant="outline"
              >
                {t`Go live`}
              </Button>
            </AlertAction>
          </Alert>
        )}
        <SidePanelSection flat title={t`What happens`}>
          <div {...stylex.props(styles.pickers)}>
            <Picker start={start} which="app" />
            <Picker start={start} which="event" />
          </div>
        </SidePanelSection>
        <SidePanelSection flat title={t`Only when`}>
          <Textarea
            aria-label={t`Only when`}
            autoResize
            onValueChange={(next) => {
              start.setRule(next);
            }}
            rows={2}
            value={start.rule}
          />
        </SidePanelSection>
        <SidePanelSection flat title={t`What it passes on`}>
          <Fields fields={start.fields} shown="last" />
          <Text color="muted" size="sm">
            {t`As the last invoice filled them, today at 14:02.`}
          </Text>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** Health: the agent step's layout, for the start that listens to an app. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const start = useStart();
  const event = `{
  "event": "purchaseInvoice.booked",
  "supplier": "Drukkerij Delta",
  "invoiceNumber": "0412",
  "amount": 1240.00,
  "invoiceDate": "2026-11-12"
}`;
  return (
    <HealthPanel
      line={t`Start · Exact`}
      mark={<ExactMark size="default" />}
      name={t`When an invoice is booked`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 7 days, against the week before`}
          >
            <StatGroup aria-label={t`Last 7 days`} columns={2}>
              <Stat
                change="+6"
                label={t`Events heard`}
                value="52"
                variant="success"
              />
              <Stat
                change="+9"
                label={t`Runs started`}
                value="46"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Did not fit the rule`}
                value="6"
                variant="default"
              />
              <Stat
                change={t`Same`}
                label={t`Last event`}
                value={t`4 min ago`}
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Events heard per day, last 7 days`}
              area
              size="lg"
              summary={t`Between 5 and 10 a day, most on Monday`}
              values={[10, 7, 8, 6, 9, 5, 7]}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Quick actions`}>
            <ItemGroup aria-label={t`Quick actions`}>
              <ActionRow icon={PlayIcon} title={t`Test with the last event`} />
              <ActionRow icon={HistoryIcon} title={t`Open the run log`} />
              <ActionRow
                icon={BellIcon}
                title={t`Tell me when it goes quiet`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="on_invoice_booked" />
              <Fact label={t`Listens to`} value={t`Invoice booked`} />
              <Fact label={t`Changed`} value={t`Monday, by Sanne`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={<Badge size="sm" variant="success">{t`Started`}</Badge>}
            card={false}
            title={t`Run 319, just now`}
          >
            <StatGroup aria-label={t`Run 319, just now`} columns={3}>
              <Stat label={t`Heard`} value="09:41" />
              <Stat label={t`Fit the rule`} value={t`Yes`} />
              <Stat label={t`Fields`} value={t`4 of 4`} />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`The event as Exact sent it`}>
            <CodeBlock language="json" size="sm">
              <CodeBlockContent>{event}</CodeBlockContent>
            </CodeBlock>
          </SidePanelSection>
        </>
      }
      settings={
        <SidePanelSection title={t`Listening`}>
          <ItemGroup aria-label={t`Listening`}>
            <SwitchRow
              line={t`Each event that fits starts a run`}
              start
              title={t`Live`}
            />
            <SwitchRow
              line={t`No event for a whole working day`}
              start={false}
              title={t`Tell me when it goes quiet`}
            />
          </ItemGroup>
        </SidePanelSection>
      }
      setup={
        <>
          <SidePanelSection title={t`Starts when`}>
            <ItemGroup aria-label={t`Starts when`}>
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
                  <ItemTitle>{start.eventName}</ItemTitle>
                  <ItemDescription>{t`Exact · the Finance administration`}</ItemDescription>
                </ItemContent>
              </Item>
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`Only when`}>
            <Textarea
              aria-label={t`Only when`}
              autoResize
              onValueChange={(next) => {
                start.setRule(next);
              }}
              rows={2}
              value={start.rule}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Passes on`}>
            <ItemGroup aria-label={t`Passes on`}>
              {start.fields.map((field) => (
                <Item key={field.id} size="sm">
                  <ItemMedia>
                    <Icon icon={field.icon} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{field.name}</ItemTitle>
                    <ItemDescription>{field.kind}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Text as="span" color="muted" size="sm">
                      {field.last}
                    </Text>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      state={<Badge size="sm" variant="success">{t`Live`}</Badge>}
    />
  );
};

/** A's card: the app's own logo, live, and the rule it waits for. */
const CardProperties = () => {
  const { t } = useLingui();
  const start = useStart();
  return (
    <StepCard
      status={{ word: t`Live`, tone: "success" }}
      subtitle={t({
        message: "Exact · Start",
        context: "an app, then what the step is",
      })}
      tile={<AppMark app={apps.exact} size="lg" />}
      title={t`When an invoice is booked`}
    >
      <Text color="muted" size="sm">
        {start.rule}
      </Text>
    </StepCard>
  );
};

/** B's card: the start's light, in test, with what came in last. */
const CardStatus = () => {
  const { t } = useLingui();
  const start = useStart();
  const [supplier, , amount] = start.fields;
  return (
    <StepCard
      status={{ word: t`Test only`, tone: "warning" }}
      subtitle={t({
        message: "Exact · Start",
        context: "an app, then what the step is",
      })}
      tile={<IconTile icon={ZapIcon} variant="gradient" />}
      title={t`When an invoice is booked`}
    >
      <PillRow>
        {[supplier, amount].map((field) =>
          field === undefined ? null : (
            <Pill key={field.id} value={field.last}>
              {field.name}
            </Pill>
          )
        )}
      </PillRow>
    </StepCard>
  );
};

export const appEventNode: NodeEntry = {
  id: "app-event",
  icon: ZapIcon,
  name: msg({
    message: "When something happens in an app",
    context: "a way a workflow starts",
  }),
  sdk: "new",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with whether it is live, how many events it heard and started, what it listens for and passes on, the last event as the app sent it, and its settings.`,
      card: () => <CardProperties />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Properties`,
      idea: msg`App, event, rule, fields and live as rows that open in place; the card shows the app's logo and the rule.`,
      card: () => <CardProperties />,
      panel: ({ onClose }) => <PanelProperties onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Status first`,
      idea: msg`Whether it is live leads, with the one way to change it; the fields show what the last invoice filled in.`,
      card: () => <CardStatus />,
      panel: ({ onClose }) => <PanelStatus onClose={onClose} />,
    },
  ],
};
