import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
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
import {
  SortableList,
  SortableListHandle,
  SortableListItem,
} from "@grasp-os/ui/components/sortable-list";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowRightIcon,
  BellIcon,
  CheckIcon,
  HistoryIcon,
  Icon,
  MinusIcon,
  PlayIcon,
  PlusIcon,
  SparklesIcon,
  SplitIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, Fact, SwitchRow } from "./panel-parts.tsx";
import { StepCard } from "./step-card.tsx";
import { StepHead } from "./step-head.tsx";

// Choose a way (concept/workflow-nodes only; the SDK's `if` has two ways,
// true and false): more than two ways out of one step, checked in order,
// the first that fits taken, and an Otherwise that is always last. The
// sample routes an invoice by its amount and its supplier.
//
// The card: the workflow runs left to right, so its ways are rows at its
// foot, each leaving the card's right edge where its line starts. In a
// run looked at, the way taken is marked and the others step back.
//
// A, Ordered ways: each way a row, its name and its rule in plain words,
//    moved by its handle, opening in place to its rule as field,
//    comparison and value. Otherwise stays last.
// B, Decision table: rows are ways, columns the fields they test; read
//    from the top, the first row that fits decides. Compact.
// C, Let Grasp choose: each way said in words, and Grasp picks one per
//    invoice (the generate step's choice, with how sure it was).
//
// D, Health: the agent step's D layout (one-line head with its state, then
//    Overview, Setup, Runs and Settings as a slider), with A's ways as Setup
//    and, in Runs, each way as it was checked for one invoice.
//
// How many runs took each way last week is said quietly, never as a chart
// (D's Overview lists them, as a quiet table).

const styles = stylex.create({
  // The card's ways: rows a hairline apart, to the card's own edge.
  ways: {
    display: "grid",
    width: "100%",
    borderBlockStart: `${size.hairline} solid ${colors.border}`,
  },
  way: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    borderBlockEnd: `${size.hairline} solid ${colors.border}`,
  },
  wayLast: { borderBlockEndWidth: 0 },
  wayName: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  taken: { fontWeight: font.weightMedium },
  passed: { color: colors.mutedForeground },
  quiet: { flexShrink: 0, color: colors.mutedForeground },
  // Where the way's line leaves: a port on the card's right edge (past
  // the Item's own inset), and the start of its line beyond it.
  port: {
    position: "absolute",
    insetInlineEnd: `calc(-1 * ${space["4"]} - ${space["1"]})`,
    insetBlockStart: "50%",
    width: space["2"],
    height: space["2"],
    marginBlockStart: `calc(-1 * ${space["1"]})`,
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: `0 0 0 ${size.hairline} ${colors.borderStrongColor}`,
  },
  line: {
    position: "absolute",
    insetInlineEnd: `calc(-1 * ${space["4"]} - ${space["8"]})`,
    insetBlockStart: "50%",
    width: space["6"],
    height: size.hairline,
    backgroundColor: colors.borderStrongColor,
  },
  lineTaken: { height: size.ringWidth, backgroundColor: colors.success },
  portTaken: {
    backgroundColor: colors.success,
    boxShadow: `0 0 0 ${size.hairline} ${colors.success}`,
  },
  // A's way: its row, then its rule when open.
  wayBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    flexGrow: 1,
    minWidth: 0,
  },
  editor: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlockEnd: space["3"],
  },
  // A rule read as a sentence: the field and the comparison as words with a
  // chevron (Select's ghost), the value a small field at the line's end.
  test: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
  },
  value: { flexGrow: 1, flexBasis: "6rem", minWidth: 0 },
  // D's views: Tabs' panel lays nothing out, so the panel's own gap holds.
  view: { display: "contents" },
  // Otherwise: lined up with the ways, past where their handles stand.
  otherwise: { marginInlineStart: `calc(${size.controlSm} + ${space["2"]})` },
});

/** What a test compares with. */
type Op = "less" | "atLeast" | "atMost" | "more" | "is" | "isNew";
type FieldId = "amount" | "supplier" | "date";

/** One test of a way: a field, how it compares, a value. */
interface Test {
  field: FieldId;
  op: Op;
  value?: string;
}

/** One way out: its name, its rule, where it goes, how often it was taken. */
interface Way {
  id: string;
  name: string;
  /** Its rule as one whole sentence. */
  rule: string;
  /** Its rule said for Grasp to judge (C). */
  words: string;
  tests: readonly Test[];
  match: "all" | "any";
  to: string;
  lastWeek: number;
}

/** The invoice's ways, Otherwise last; the words for fields and comparisons. */
const useWays = () => {
  const { t, i18n } = useLingui();
  const euro = (amount: number) =>
    new Intl.NumberFormat(i18n.locale, {
      style: "currency",
      currency: "EUR",
      maximumFractionDigits: 0,
    }).format(amount);
  const low = euro(500);
  const high = euro(5000);
  const ways: Way[] = [
    {
      id: "small",
      name: t`Under ${low}`,
      rule: t`When the amount is less than ${low}`,
      words: t`Small invoices from suppliers we know.`,
      tests: [{ field: "amount", op: "less", value: low }],
      match: "all",
      to: t`Book in Exact`,
      lastWeek: 31,
    },
    {
      id: "middle",
      name: t`${low} to ${high}`,
      rule: t`When the amount is at least ${low} and at most ${high}`,
      words: t`Ordinary purchases a team lead can approve.`,
      tests: [
        { field: "amount", op: "atLeast", value: low },
        { field: "amount", op: "atMost", value: high },
      ],
      match: "all",
      to: t`Ask the team lead`,
      lastWeek: 12,
    },
    {
      id: "large",
      name: t`Over ${high} or a new supplier`,
      rule: t`When the amount is more than ${high}, or the supplier is new`,
      words: t`Large amounts, and any supplier we have not paid before.`,
      tests: [
        { field: "amount", op: "more", value: high },
        { field: "supplier", op: "isNew" },
      ],
      match: "any",
      to: t`Ask finance`,
      lastWeek: 4,
    },
  ];
  const otherwise = {
    name: t({
      message: "Otherwise",
      context: "the way a condition takes when no other fits",
    }),
    to: t`Send to the Inbox`,
    lastWeek: 1,
  };
  const fields: Record<FieldId, string> = {
    amount: t`Amount`,
    supplier: t`Supplier`,
    date: t`Invoice date`,
  };
  const ops: Record<Op, string> = {
    less: t`is less than`,
    atLeast: t`is at least`,
    atMost: t`is at most`,
    more: t`is more than`,
    is: t`is`,
    isNew: t`is new`,
  };
  return { ways, otherwise, fields, ops, low, high, euro };
};

type Ways = ReturnType<typeof useWays>;

/** How often a way was taken last week, quietly. */
const useLastWeek = () => (count: number) =>
  plural(count, {
    one: "# run last week",
    other: "# runs last week",
  });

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
      icon={<IconTile icon={SplitIcon} />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`Route the invoice`}
    />
  );
};

// ---- The card -------------------------------------------------------------------------------------

/** The card's ways: one row each, Otherwise last, each leaving the right edge. */
const WayRows = ({
  rows,
  taken,
}: {
  rows: readonly { id: string; name: string; end?: string }[];
  /** The way a run took, if a run is looked at. */
  taken?: string;
}) => (
  <span {...stylex.props(styles.ways)}>
    {rows.map((row, index) => {
      const isTaken = taken === row.id;
      const stepsBack = taken !== undefined && !isTaken;
      return (
        <span
          key={row.id}
          {...stylex.props(
            styles.way,
            index === rows.length - 1 && styles.wayLast
          )}
        >
          <span
            {...stylex.props(
              styles.wayName,
              isTaken && styles.taken,
              stepsBack && styles.passed
            )}
          >
            {row.name}
          </span>
          {isTaken ? <Icon icon={CheckIcon} /> : null}
          {row.end === undefined ? null : (
            <span {...stylex.props(styles.quiet)}>{row.end}</span>
          )}
          <span
            aria-hidden="true"
            {...stylex.props(styles.line, isTaken && styles.lineTaken)}
          />
          <span
            aria-hidden="true"
            {...stylex.props(styles.port, isTaken && styles.portTaken)}
          />
        </span>
      );
    })}
  </span>
);

/** The card's rows from the ways, Otherwise last. */
const rowsOf = (
  data: Ways,
  end?: (way: { id: string; lastWeek: number }) => string | undefined
) => [
  ...data.ways.map((way) => ({ id: way.id, name: way.name, end: end?.(way) })),
  {
    id: "otherwise",
    name: data.otherwise.name,
    end: end?.({ id: "otherwise", lastWeek: data.otherwise.lastWeek }),
  },
];

/** A's card: set up, each way with how often it was taken last week. */
const CardOrdered = () => {
  const { t } = useLingui();
  const data = useWays();
  const count = plural(data.ways.length + 1, {
    one: "# way",
    other: "# ways",
  });
  return (
    <StepCard
      foot={<WayRows rows={rowsOf(data, (way) => String(way.lastWeek))} />}
      subtitle={t`Choose a way · ${count}`}
      tile={<IconTile icon={SplitIcon} />}
      title={t`Route the invoice`}
    />
  );
};

/** B's card: in a run looked at, the way taken marked, the others back. */
const CardRun = () => {
  const { t } = useLingui();
  const data = useWays();
  return (
    <StepCard
      foot={<WayRows rows={rowsOf(data)} taken="middle" />}
      status={{ word: t`Done`, tone: "success" }}
      subtitle={t`Choose a way · factuur-0412.pdf`}
      tile={<IconTile icon={SplitIcon} />}
      title={t`Route the invoice`}
    />
  );
};

/** C's card: Grasp chose, with how sure it was beside the way taken. */
const CardChosen = () => {
  const { t, i18n } = useLingui();
  const data = useWays();
  // How sure Grasp was, in words a person reads, never a raw score.
  const sure = new Intl.NumberFormat(i18n.locale, { style: "percent" }).format(
    0.92
  );
  const score = t`${sure} sure`;
  return (
    <StepCard
      foot={
        <WayRows
          rows={rowsOf(data, (way) =>
            way.id === "middle" ? score : undefined
          )}
          taken="middle"
        />
      }
      status={{ word: t`Grasp chose`, tone: "info" }}
      subtitle={t`Choose a way · factuur-0412.pdf`}
      tile={<IconTile icon={SparklesIcon} variant="tinted" />}
      title={t`Route the invoice`}
    />
  );
};

// ---- A: ordered ways ------------------------------------------------------------------------------

/** One test as three pickers: the field, how it compares, the value. */
const TestRow = ({ test, data }: { test: Test; data: Ways }) => {
  const { t } = useLingui();
  const [field, setField] = useState<string>(test.field);
  const [op, setOp] = useState<string>(test.op);
  const [value, setValue] = useState(test.value ?? "");
  const fieldItems = Object.entries(data.fields).map(([id, label]) => ({
    value: id,
    label,
  }));
  const opItems = Object.entries(data.ops).map(([id, label]) => ({
    value: id,
    label,
  }));
  return (
    <div {...stylex.props(styles.test)}>
      <Select
        items={fieldItems}
        onValueChange={(next) => {
          if (next !== null) {
            setField(next);
          }
        }}
        value={field}
      >
        <SelectTrigger aria-label={t`Field`} size="sm" variant="ghost">
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
      <Select
        items={opItems}
        onValueChange={(next) => {
          if (next !== null) {
            setOp(next);
          }
        }}
        value={op}
      >
        <SelectTrigger aria-label={t`Comparison`} size="sm" variant="ghost">
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
      {op === "isNew" ? null : (
        <Input
          aria-label={t`Value`}
          onValueChange={(next) => {
            setValue(next);
          }}
          size="sm"
          style={styles.value}
          value={value}
        />
      )}
    </div>
  );
};

/** A way's rule, open in place: all or any, its tests, and where it goes. */
const Rule = ({ way, data }: { way: Way; data: Ways }) => {
  const { t } = useLingui();
  const [match, setMatch] = useState<string>(way.match);
  return (
    <div {...stylex.props(styles.editor)}>
      {way.tests.length > 1 ? (
        <ToggleGroup
          fullWidth
          aria-label={t`Which tests must hold`}
          onValueChange={(next) => {
            const [value] = next;
            if (value !== undefined) {
              setMatch(value);
            }
          }}
          size="sm"
          value={[match]}
        >
          <ToggleGroupItem value="all">{t`All of these`}</ToggleGroupItem>
          <ToggleGroupItem value="any">{t`Any of these`}</ToggleGroupItem>
        </ToggleGroup>
      ) : null}
      {way.tests.map((test) => (
        <TestRow data={data} key={`${test.field}-${test.op}`} test={test} />
      ))}
      <KeyValueList
        items={[
          {
            id: "to",
            icon: ArrowRightIcon,
            label: t`Goes to`,
            value: way.to,
          },
        ]}
        orientation="horizontal"
      />
    </div>
  );
};

/** A's ways in order, each opening to its rule; Otherwise fixed last. */
const OrderedWays = ({
  counts = true,
  closed = false,
}: {
  /** Each way with how often it was taken last week. */
  counts?: boolean;
  /** Every way starts closed. */
  closed?: boolean;
}) => {
  const { t } = useLingui();
  const data = useWays();
  const lastWeek = useLastWeek();
  const { to: rest } = data.otherwise;
  const [order, setOrder] = useState(data.ways.map((way) => way.id));
  const [open, setOpen] = useState<string | undefined>(
    closed ? undefined : "middle"
  );
  return (
    <SidePanelSection
      action={
        <Button size="xs" variant="ghost">
          <Icon icon={PlusIcon} />
          {t`Add a way`}
        </Button>
      }
      card={false}
      title={t`Ways, checked in order`}
    >
      <SortableList
        aria-label={t`Ways, checked in order`}
        onValueChange={(next) => {
          setOrder(next);
        }}
        value={order}
      >
        {order.map((id) => {
          const way = data.ways.find((each) => each.id === id);
          if (way === undefined) {
            return null;
          }
          const { name } = way;
          return (
            <SortableListItem key={id} textValue={name} value={id}>
              <SortableListHandle aria-label={t`Move ${name}`} />
              <div {...stylex.props(styles.wayBody)}>
                <Item
                  active={open === id}
                  onClick={() => {
                    setOpen(open === id ? undefined : id);
                  }}
                  size="xs"
                >
                  <ItemContent>
                    <ItemTitle>{name}</ItemTitle>
                    <ItemDescription>{way.rule}</ItemDescription>
                  </ItemContent>
                  {counts ? (
                    <ItemDetail>{lastWeek(way.lastWeek)}</ItemDetail>
                  ) : null}
                </Item>
                {open === id ? <Rule data={data} way={way} /> : null}
              </div>
            </SortableListItem>
          );
        })}
      </SortableList>
      <ItemGroup aria-label={data.otherwise.name}>
        <Item size="xs" style={styles.otherwise}>
          <ItemContent>
            <ItemTitle>{data.otherwise.name}</ItemTitle>
            <ItemDescription>
              {t`If no way above fits: ${rest}`}
            </ItemDescription>
          </ItemContent>
          {counts ? (
            <ItemDetail>{lastWeek(data.otherwise.lastWeek)}</ItemDetail>
          ) : null}
        </Item>
      </ItemGroup>
    </SidePanelSection>
  );
};

/** A: the ways in order, each opening to its rule; Otherwise fixed last. */
const PanelOrdered = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <OrderedWays />
      </SidePanelContent>
    </SidePanel>
  );
};

// ---- B: decision table ----------------------------------------------------------------------------

/** B: rows are ways, columns the fields tested; the first row that fits decides. */
const PanelTable = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const { low, high, otherwise } = useWays();
  const any = t({ message: "Any", context: "a table cell: any value fits" });
  // A decision table tests every column at once, so "over €5.000 or a new
  // supplier" is two rows to the same step; the new supplier is checked first.
  const rows = [
    { id: "new", amount: any, supplier: t`New`, to: t`Ask finance`, count: 1 },
    {
      id: "small",
      amount: t`Less than ${low}`,
      supplier: t`Known`,
      to: t`Book in Exact`,
      count: 31,
    },
    {
      id: "middle",
      amount: t`${low} to ${high}`,
      supplier: t`Known`,
      to: t`Ask the team lead`,
      count: 12,
    },
    {
      id: "large",
      amount: t`More than ${high}`,
      supplier: t`Known`,
      to: t`Ask finance`,
      count: 3,
    },
    {
      id: "otherwise",
      amount: any,
      supplier: any,
      to: otherwise.to,
      count: otherwise.lastWeek,
    },
  ];
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection
          action={
            <Button size="xs" variant="ghost">
              <Icon icon={PlusIcon} />
              {t`Add a row`}
            </Button>
          }
          card={false}
          title={t`Ways`}
        >
          <Table density="compact">
            <TableHeader>
              <TableRow>
                <TableHead wrap>{t`Amount`}</TableHead>
                <TableHead wrap>{t`Supplier`}</TableHead>
                <TableHead wrap>{t`Goes to`}</TableHead>
                <TableHead align="end" wrap>
                  {t`Last week`}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow interactive key={row.id}>
                  <TableCell wrap>{row.amount}</TableCell>
                  <TableCell wrap>{row.supplier}</TableCell>
                  <TableCell rowHeader>{row.to}</TableCell>
                  <TableCell align="end">
                    <Text color="muted" size="sm">
                      {String(row.count)}
                    </Text>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Text color="muted" size="sm">
            {t`Read from the top: the first row that fits decides. The last row takes the rest.`}
          </Text>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

// ---- C: let Grasp choose --------------------------------------------------------------------------

/** C: each way said in words; Grasp picks one per invoice. */
const PanelWords = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const data = useWays();
  const lastWeek = useLastWeek();
  const [unsure, setUnsure] = useState("otherwise");
  const [hint, setHint] = useState(
    t`Look at the amount and whether we have paid this supplier before.`
  );
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection flat title={t`What Grasp looks at`}>
          <Textarea
            aria-label={t`What Grasp looks at`}
            autoResize
            onValueChange={(next) => {
              setHint(next);
            }}
            rows={2}
            value={hint}
          />
        </SidePanelSection>
        <SidePanelSection
          action={
            <Button size="xs" variant="ghost">
              <Icon icon={PlusIcon} />
              {t`Add a way`}
            </Button>
          }
          flat
          title={t`Ways`}
        >
          <ItemGroup aria-label={t`Ways`}>
            {data.ways.map((way) => (
              <Item key={way.id} size="xs">
                <ItemContent>
                  <ItemTitle>{way.to}</ItemTitle>
                  <ItemDescription>{way.words}</ItemDescription>
                </ItemContent>
                <ItemDetail>{lastWeek(way.lastWeek)}</ItemDetail>
              </Item>
            ))}
          </ItemGroup>
        </SidePanelSection>
        <SidePanelSection flat title={t`When Grasp is not sure`}>
          <ToggleGroup
            fullWidth
            aria-label={t`When Grasp is not sure`}
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                setUnsure(value);
              }
            }}
            size="sm"
            value={[unsure]}
          >
            <ToggleGroupItem value="otherwise">
              {t`Send to the Inbox`}
            </ToggleGroupItem>
            <ToggleGroupItem value="ask">{t`Ask someone`}</ToggleGroupItem>
          </ToggleGroup>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

// ---- D: health ------------------------------------------------------------------------------------

/** D: a one-line head with its state, over how it routes, its ways, its runs and its settings. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const data = useWays();
  const count = plural(data.ways.length + 1, {
    one: "# way",
    other: "# ways",
  });
  const routed = [
    ...data.ways.map((way) => ({
      id: way.id,
      name: way.name,
      n: way.lastWeek,
    })),
    {
      id: "otherwise",
      name: data.otherwise.name,
      n: data.otherwise.lastWeek,
    },
  ];
  const total = routed.reduce((sum, way) => sum + way.n, 0);
  const amount = data.euro(1240);
  const { low } = data;
  const takes = 30;
  // The last run's invoice, checked from the top: the first way did not
  // fit, the second did and was taken, the rest were never looked at.
  const checked = routed.map((way) => {
    if (way.id === "small") {
      return {
        ...way,
        result: "no" as const,
        line: t`${amount} is not less than ${low}`,
      };
    }
    if (way.id === "middle") {
      return {
        ...way,
        result: "taken" as const,
        line: t`Fits`,
      };
    }
    return { ...way, result: "skipped" as const, line: t`Not checked` };
  });
  const input = `{
  "amount": 1240.00,
  "supplier": "Drukkerij Delta",
  "newSupplier": false
}`;
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Tabs defaultValue="overview">
        <SidePanelContent>
          <StepHead
            line={t`Choose a way · ${count}`}
            mark={<IconTile icon={SplitIcon} />}
            name={t`Route the invoice`}
            onClose={onClose}
            state={<Badge size="sm" variant="success">{t`Active`}</Badge>}
          />
          <TabsList aria-label={t`Step`} fullWidth>
            <TabsTrigger value="overview">{t`Overview`}</TabsTrigger>
            <TabsTrigger value="setup">{t`Setup`}</TabsTrigger>
            <TabsTrigger value="runs">{t`Runs`}</TabsTrigger>
            <TabsTrigger value="settings">{t`Settings`}</TabsTrigger>
          </TabsList>
          <TabsContent style={styles.view} value="overview">
            <SidePanelSection
              card={false}
              title={t`Last 7 days, against the week before`}
            >
              <StatGroup aria-label={t`Last 7 days`} columns={2}>
                <Stat
                  change="+9"
                  label={t`Invoices routed`}
                  value={String(total)}
                  variant="success"
                />
                <Stat
                  change={t`Same`}
                  label={t`Took Otherwise`}
                  value={String(data.otherwise.lastWeek)}
                  variant="default"
                />
                <Stat
                  change={t`Same`}
                  label={t`Missing a field`}
                  value="0"
                  variant="default"
                />
                <Stat
                  change={t`Same`}
                  label={t`Takes`}
                  value={t`${takes} ms`}
                  variant="default"
                />
              </StatGroup>
            </SidePanelSection>
            <SidePanelSection card={false} title={t`Where they went`}>
              <Table density="compact">
                <TableBody>
                  {routed.map(({ id, name, n }) => (
                    <TableRow key={id}>
                      <TableCell rowHeader>{name}</TableCell>
                      <TableCell align="end">
                        <Text color="muted" size="sm">
                          {String(n)}
                        </Text>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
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
                  title={t`Tell me when Otherwise is taken`}
                />
              </ItemGroup>
            </SidePanelSection>
            <SidePanelSection title={t`Details`}>
              <ItemGroup aria-label={t`Details`}>
                <Fact label={t`Step ID`} value="route_invoice" />
                <Fact
                  label={t`Checks`}
                  value={t`In order, the first that fits`}
                />
                <Fact label={t`Changed`} value={t`Monday, by Sanne`} />
              </ItemGroup>
            </SidePanelSection>
          </TabsContent>
          <TabsContent style={styles.view} value="setup">
            <OrderedWays closed counts={false} />
          </TabsContent>
          <TabsContent style={styles.view} value="runs">
            <SidePanelSection title={t`Run 319, just now`}>
              <ItemGroup aria-label={t`Run 319, just now`}>
                <Fact
                  label={t`This step`}
                  value={<Badge size="sm" variant="success">{t`Done`}</Badge>}
                />
                <Fact label={t`Invoice`} value="factuur-0412.pdf" />
                <Fact label={t`Amount`} value={amount} />
              </ItemGroup>
            </SidePanelSection>
            <SidePanelSection title={t`Each way, as it was checked`}>
              <ItemGroup aria-label={t`Each way, as it was checked`}>
                {checked.map((way) => (
                  <Item key={way.id} size="sm">
                    <ItemMedia variant="icon">
                      <Icon
                        icon={
                          {
                            no: XIcon,
                            taken: CheckIcon,
                            skipped: MinusIcon,
                          }[way.result]
                        }
                      />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{way.name}</ItemTitle>
                      <ItemDescription>{way.line}</ItemDescription>
                    </ItemContent>
                    {way.result === "taken" ? (
                      <ItemActions>
                        <Badge size="sm" variant="success">{t`Taken`}</Badge>
                      </ItemActions>
                    ) : null}
                  </Item>
                ))}
              </ItemGroup>
            </SidePanelSection>
            <SidePanelSection card={false} title={t`What it looked at`}>
              <CodeBlock language="json" size="sm">
                <CodeBlockContent>{input}</CodeBlockContent>
              </CodeBlock>
            </SidePanelSection>
          </TabsContent>
          <TabsContent style={styles.view} value="settings">
            <SidePanelSection title={t`When a field cannot be read`}>
              <ItemGroup aria-label={t`When a field cannot be read`}>
                <SwitchRow
                  line={t`Instead of stopping the run`}
                  start
                  title={t`Take Otherwise`}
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
          </TabsContent>
        </SidePanelContent>
      </Tabs>
    </SidePanel>
  );
};

export const conditionNode: NodeEntry = {
  id: "condition",
  icon: SplitIcon,
  name: msg({
    message: "Choose a way",
    context: "a workflow step with more than two ways out",
  }),
  sdk: "new",
  directions: [
    {
      id: "d",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with its state, where invoices went, the ways as setup, and each way as one run checked it.`,
      card: () => <CardOrdered />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Ordered ways`,
      idea: msg`Each way a row with its rule in words, moved by its handle and opened in place to edit; Otherwise stays last.`,
      card: () => <CardOrdered />,
      panel: ({ onClose }) => <PanelOrdered onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Decision table`,
      idea: msg`Rows are ways and columns the fields they test, read from the top; the card shows a run, the way taken marked.`,
      card: () => <CardRun />,
      panel: ({ onClose }) => <PanelTable onClose={onClose} />,
    },
    {
      id: "c",
      name: msg`Let Grasp choose`,
      idea: msg`Each way said in words and Grasp picks one per invoice, saying how sure it was; the generate step's choice.`,
      card: () => <CardChosen />,
      panel: ({ onClose }) => <PanelWords onClose={onClose} />,
    },
  ],
};
