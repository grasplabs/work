import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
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
  SidePanelSectionAdd,
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ArrowLeftIcon,
  BellIcon,
  CalendarIcon,
  HashIcon,
  HistoryIcon,
  Icon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareCheckIcon,
  TypeIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatList } from "../../format.ts";
import { Pill } from "../canvas/card-pill.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, Fact, SwitchRow } from "./panel-parts.tsx";
import { PillRow, StepCard } from "./step-card.tsx";

// Set data (concept/workflow-nodes only; the SDK has no such step yet):
// works out values once so later steps use them by name, such as the
// total with VAT, the supplier in capitals, a field picked from an
// earlier step. Two directions:
//
// A, Values: Linear's property rows. One row per value, its result for
//    the last invoice at its end; a press opens how it is worked out and
//    what kind of value it is.
// B, In words: the person writes what to set as sentences; under it,
//    what that makes for the last invoice, value by value, to check.
//
// Kinds are plain words (Text, Amount, Date, Yes or no), never types.

const styles = stylex.create({
  // A row's detail: how it is worked out, then its kind.
  rule: { display: "flex", flexDirection: "column", gap: space["2"] },
});

/** What kind of value it is, in plain words. */
type Kind = "text" | "amount" | "number" | "date" | "yesNo";

/** Every kind, in the order the picker lists them. */
const kindList: readonly Kind[] = ["text", "amount", "number", "date", "yesNo"];

const kindIcon: Record<Kind, IconData> = {
  text: TypeIcon,
  amount: HashIcon,
  number: HashIcon,
  date: CalendarIcon,
  yesNo: SquareCheckIcon,
};

/** One value the step sets. */
interface Value {
  id: string;
  name: string;
  /** How it is worked out, in plain words. */
  rule: string;
  /** Taken as it is from an earlier step, not worked out. */
  picked?: { step: string; field: string };
  kind: Kind;
  /** What it came to for the last invoice. */
  result: string;
}

/** The values for the invoice workflow, and the words for their kinds. */
const useValues = () => {
  const { t, i18n } = useLingui();
  const euro = (amount: number) =>
    new Intl.NumberFormat(i18n.locale, {
      style: "currency",
      currency: "EUR",
    }).format(amount);
  const day = new Intl.DateTimeFormat(i18n.locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(2026, 11, 12));
  const values: Value[] = [
    {
      id: "total",
      name: t`Total with VAT`,
      rule: t`The amount times 1.21`,
      kind: "amount",
      result: euro(1500.4),
    },
    {
      id: "supplier",
      name: t`Supplier name`,
      rule: t`The supplier, in capitals`,
      kind: "text",
      result: "DRUKKERIJ DELTA",
    },
    {
      id: "number",
      name: t`Invoice number`,
      rule: t`Taken from Read the invoice`,
      picked: { step: t`Read the invoice`, field: t`Invoice number` },
      kind: "text",
      result: "0412",
    },
    {
      id: "due",
      name: t`Pay by`,
      rule: t`The invoice date plus 30 days`,
      kind: "date",
      result: day,
    },
  ];
  const kinds: Record<Kind, string> = {
    text: t({ message: "Text", context: "a kind of value" }),
    amount: t({ message: "Amount", context: "a kind of value" }),
    number: t({ message: "Number", context: "a kind of value" }),
    date: t({ message: "Date", context: "a kind of value" }),
    yesNo: t({ message: "Yes or no", context: "a kind of value" }),
  };
  return { values, kinds };
};

/** The panel's head: the step's tile, its name, and Test. */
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
      description={t`Works out values once, so later steps can use them by name.`}
      icon={<IconTile icon={PencilIcon} />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`Set invoice values`}
    />
  );
};

/** A's detail for one value: how it is worked out, then its kind. */
const Rule = ({ value }: { value: Value }) => {
  const { t } = useLingui();
  const { kinds } = useValues();
  const [rule, setRule] = useState(value.rule);
  const [kind, setKind] = useState<Kind>(value.kind);
  const items = kindList.map((each) => ({
    value: each,
    label: kinds[each],
  }));
  return (
    <div {...stylex.props(styles.rule)}>
      {value.picked === undefined ? (
        <Textarea
          aria-label={t`How it is worked out`}
          autoResize
          onValueChange={(next) => {
            setRule(next);
          }}
          rows={2}
          value={rule}
        />
      ) : (
        <ItemGroup aria-label={t`Taken from`}>
          <Item size="xs">
            <ItemMedia>
              <Icon icon={ArrowLeftIcon} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{value.picked.field}</ItemTitle>
              <ItemDescription>{value.picked.step}</ItemDescription>
            </ItemContent>
          </Item>
        </ItemGroup>
      )}
      <Select
        items={items}
        onValueChange={(next) => {
          const found = kindList.find((each) => each === next);
          if (found !== undefined) {
            setKind(found);
          }
        }}
        value={kind}
      >
        <SelectTrigger aria-label={t`Kind of value`} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
    </div>
  );
};

/** A: one row per value, its result at its end, opening to its rule. */
const PanelValues = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const { values } = useValues();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection
          action={
            <Button size="xs" variant="ghost">
              <Icon icon={PlusIcon} />
              {t`Add value`}
            </Button>
          }
          card={false}
          title={t`Values`}
        >
          <KeyValueList
            items={values.map((value) => ({
              id: value.id,
              icon: kindIcon[value.kind],
              label: value.name,
              value: value.result,
              detail: <Rule value={value} />,
            }))}
            orientation="horizontal"
          />
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** B: what to set, in sentences; under it what that makes, to check. */
const PanelWords = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const { values, kinds } = useValues();
  const [words, setWords] = useState(
    [
      t`Total with VAT is the amount times 1.21.`,
      t`Supplier name is the supplier, in capitals.`,
      t`Invoice number is taken from Read the invoice.`,
      t`Pay by is the invoice date plus 30 days.`,
    ].join("\n")
  );
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection flat title={t`What to set`}>
          <Textarea
            aria-label={t`What to set`}
            autoResize
            onValueChange={(next) => {
              setWords(next);
            }}
            rows={5}
            value={words}
          />
        </SidePanelSection>
        <SidePanelSection
          action={
            <Button size="xs" variant="ghost">
              <Icon icon={RefreshCwIcon} />
              {t`Check again`}
            </Button>
          }
          flat
          title={t`For factuur-0412.pdf`}
        >
          <ItemGroup aria-label={t`Values`}>
            {values.map((value) => (
              <Item key={value.id} size="xs">
                <ItemMedia>
                  <Icon icon={kindIcon[value.kind]} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{value.name}</ItemTitle>
                  <ItemDescription>{value.result}</ItemDescription>
                </ItemContent>
                <ItemDetail>{kinds[value.kind]}</ItemDetail>
              </Item>
            ))}
          </ItemGroup>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** Health: the agent step's layout, for a step that works out values. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const { values, kinds } = useValues();
  const count = plural(values.length, { one: "# value", other: "# values" });
  return (
    <HealthPanel
      line={t`Set data · ${count}`}
      mark={<IconTile icon={PencilIcon} />}
      name={t`Set invoice values`}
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
                label={t`Invoices`}
                value="46"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Takes`}
                value="4 ms"
                variant="default"
              />
              <Stat
                change="+1"
                label={t`Left empty`}
                value="1"
                variant="warning"
              />
              <Stat
                change={t`Same`}
                label={t`Failed`}
                value="0"
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Invoices per day, last 7 days`}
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
                title={t`Tell me when a value is left empty`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="set_values" />
              <Fact label={t`Used by`} value={t`3 later steps`} />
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
              <Stat label={t`Took`} value="4 ms" />
              <Stat label={t`Set`} value={t`4 of 4`} />
              <Stat label={t`Left empty`} value="0" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection title={t`What each came to`}>
            <ItemGroup aria-label={t`What each came to`}>
              {values.map((value) => (
                <Item key={value.id} size="sm">
                  <ItemMedia>
                    <Icon icon={kindIcon[value.kind]} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{value.name}</ItemTitle>
                    <ItemDescription>{kinds[value.kind]}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Text as="span" size="sm">
                      {value.result}
                    </Text>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`When a value cannot be worked out`}>
            <ItemGroup aria-label={t`When a value cannot be worked out`}>
              <SwitchRow
                line={t`Later steps see it empty`}
                start
                title={t`Leave it empty`}
              />
              <SwitchRow
                line={t`Finance gets a note in their Inbox`}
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
        <SidePanelSection title={t`Values`}>
          <ItemGroup aria-label={t`Values`}>
            {values.map((value) => (
              <Item
                key={value.id}
                onClick={() => {
                  // The studio opens nothing yet.
                }}
                size="sm"
              >
                <ItemMedia>
                  <Icon icon={kindIcon[value.kind]} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{value.name}</ItemTitle>
                  <ItemDescription>{value.rule}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
          <SidePanelSectionAdd>{t`Add value`}</SidePanelSectionAdd>
        </SidePanelSection>
      }
      state={<Badge size="sm" variant="success">{t`Active`}</Badge>}
    />
  );
};

/** A's card: the head, then each value and what it came to, as pills. */
const CardValues = () => {
  const { t } = useLingui();
  const { values } = useValues();
  const count = plural(values.length, { one: "# value", other: "# values" });
  return (
    <StepCard
      subtitle={t`Set data · ${count}`}
      tile={<IconTile icon={PencilIcon} />}
      title={t`Set invoice values`}
    >
      <PillRow>
        {values.map((value) => (
          <Pill key={value.id} value={value.result}>
            {value.name}
          </Pill>
        ))}
      </PillRow>
    </StepCard>
  );
};

/** B's card: a short card, the values' names on its quiet line. */
const CardWords = () => {
  const { t } = useLingui();
  const { values } = useValues();
  const names = formatList(values.map((value) => value.name));
  return (
    <StepCard
      subtitle={names}
      tile={<IconTile icon={PencilIcon} />}
      title={t`Set invoice values`}
    />
  );
};

export const setDataNode: NodeEntry = {
  id: "set-data",
  icon: PencilIcon,
  name: msg({
    message: "Set data",
    context: "a workflow step that sets values",
  }),
  sdk: "new",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with its state, how it has gone, each value and how it is worked out, what each came to in the last run, and its settings.`,
      card: () => <CardValues />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Values`,
      idea: msg`One row per value with its result for the last invoice; a press opens how it is worked out.`,
      card: () => <CardValues />,
      panel: ({ onClose }) => <PanelValues onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`In words`,
      idea: msg`Say what to set in sentences; under them, what that makes for the last invoice.`,
      card: () => <CardWords />,
      panel: ({ onClose }) => <PanelWords onClose={onClose} />,
    },
  ],
};
