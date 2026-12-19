/**
 * What one company takes in AI, and what that costs Grasp, composed as
 * the organization's Overview is, under what staff set for its Grasp's AI
 * (src/admin/grasp-ai.tsx): what it cost first (a month against the month
 * before and against what the contract covers, and everything so far),
 * then that over time, split by model or by use, with the line the
 * contract covers; then what it took (tokens, minutes by voice), each use
 * with the models that did it, and each model; last what Grasp's own AI
 * features cost on Grasp's keys for it. Everything so far, or one month
 * alone. Every figure is the model's (`usageOf`, `usageIn`): what core
 * counted as it happened, and what the model works out from what happened
 * before it counted, in euros at the admin's sample prices; a model
 * without a price says so, never a cost of nothing.
 *
 * Not here yet, as the prototype has it: the numbers workflow by
 * workflow, which need the company's live workflows, and core doesn't send
 * those yet.
 */

import {
  MODEL_NAMES,
  MODELS,
  PURPOSES,
  usageIn,
} from "@grasp-os/shared/admin/admin-usage";
import type {
  Model,
  Purpose,
  Usage,
  Use,
  UsePeriod,
} from "@grasp-os/shared/admin/admin-usage";
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import type { AiStatusReport } from "@grasp-os/shared/ai-status-report";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  ChartBar,
  ChartContainer,
  ChartGrid,
  ChartLegend,
  ChartReferenceLine,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from "@grasp-os/ui/components/chart";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { Choice } from "./choice.tsx";
import { MissingFigure } from "./figures.tsx";
import { GraspAiSettings } from "./grasp-ai.tsx";
import { useOrganization } from "./organization.tsx";
import { EmptyPart } from "./page-part.tsx";
import { OrganizationPlatformSpend } from "./platform-spend.tsx";
import { sectionTo, sectionWords } from "./sections.ts";
import {
  allowanceUse,
  euro,
  euros,
  formatDay,
  formatMonth,
  formatPercent,
  shortCount,
  whole,
} from "./words.ts";

/** Every month together, as the choice of month says it. */
const allMonths = "all";

/**
 * The most parts a bar is split into: Damsko's chart has five tones, the
 * value colour and then four, and a sixth part would repeat the fifth.
 */
const mostParts = 5;

// Under forced colours, every part in the text colour, as the chart draws its own.
const FORCED = media.forcedColors;

/** The chart's tones in its order, so a model's swatch is its colour in the bars. */
const tones = stylex.create({
  0: {
    fill: { default: colors.chartPlain, [FORCED]: "CanvasText" },
    backgroundColor: { default: colors.chartPlain, [FORCED]: "CanvasText" },
  },
  1: {
    fill: { default: colors.chart2, [FORCED]: "CanvasText" },
    backgroundColor: { default: colors.chart2, [FORCED]: "CanvasText" },
  },
  2: {
    fill: { default: colors.chart3, [FORCED]: "CanvasText" },
    backgroundColor: { default: colors.chart3, [FORCED]: "CanvasText" },
  },
  3: {
    fill: { default: colors.chart4, [FORCED]: "CanvasText" },
    backgroundColor: { default: colors.chart4, [FORCED]: "CanvasText" },
  },
  4: {
    fill: { default: colors.chart5, [FORCED]: "CanvasText" },
    backgroundColor: { default: colors.chart5, [FORCED]: "CanvasText" },
  },
});

/** A tone by its place among the parts: past the fifth, the fifth's. */
const toneAt = (index: number) =>
  [tones[0], tones[1], tones[2], tones[3], tones[4]][
    Math.min(index, mostParts - 1)
  ];

const styles = stylex.create({
  modelTable: { display: { default: "none", [media.md]: "block" } },
  modelCards: { display: { default: "grid", [media.md]: "none" } },
  // The page's parts, a step further apart than the lines within each, as the Overview's.
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  month: { width: "12rem", maxWidth: "100%" },
  // What it took: its figures, each use and its models, then each model.
  took: { display: "flex", flexDirection: "column", gap: space["6"] },
  // A use's models, as one bar of their shares, and each named with its share.
  shares: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    marginBlockStart: space["1"],
  },
  bar: { display: "block", width: "100%", height: "0.5rem" },
  part: { stroke: colors.background },
  models: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["3"],
    rowGap: space["1"],
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  model: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    whiteSpace: "nowrap",
  },
  swatch: {
    width: "0.5rem",
    height: "0.5rem",
    flexShrink: 0,
    borderRadius: radius.xs,
  },
  figure: { fontVariantNumeric: "tabular-nums" },
});

/** What AI is used for, in plain staff labels. */
const purposeWords: Record<Purpose, string> = {
  reading: "Reading",
  interviews: "Interviews",
  drawing: "Workflow mapping",
  chat: "Chat",
  runs: "Workflows",
  opinions: "Company opinions",
};

/** What does the work: a model by its own name, and Stephen's voice services. */
const modelWords: Record<Model, string> = {
  opus: MODEL_NAMES.opus,
  sonnet: MODEL_NAMES.sonnet,
  haiku: MODEL_NAMES.haiku,
  mistralMedium: MODEL_NAMES.mistralMedium,
  mistralSmall: MODEL_NAMES.mistralSmall,
  voice: "Stephen’s voice",
  ears: "Stephen’s transcription",
  conversation: "Stephen’s live interviews",
  other: MODEL_NAMES.other,
};

/** Whether a use took anything at all: tokens, minutes or money. */
const taken = (use: Use): boolean =>
  use.tokensIn + use.tokensOut + use.spoken + use.heard + use.spend > 0;

/** What `each` of `items` comes to, together. */
const sumOf = <Each,>(items: readonly Each[], each: (item: Each) => number) =>
  items.reduce((sum, item) => sum + each(item), 0);

type Split = "model" | "purpose";

/** One part of a bar: its key in the chart's rows, its words, and what it gathers. */
interface BarPart<Key extends string> {
  key: string;
  label: string;
  members: readonly Key[];
}

/**
 * What the bars are split into, the costliest at the foot: each on its own
 * while there are five or fewer, else the four costliest and the rest
 * together, as the chart tells five apart.
 */
const partsOf = <Key extends string>(
  keys: readonly Key[],
  spent: (key: Key) => number,
  words: Record<Key, string>,
  rest: string
): BarPart<Key>[] => {
  const ranked = keys
    .filter((key) => spent(key) > 0)
    .toSorted((one, other) => spent(other) - spent(one));
  const own =
    ranked.length <= mostParts ? ranked : ranked.slice(0, mostParts - 1);
  const parts: BarPart<Key>[] = own.map((key) => ({
    key,
    label: words[key],
    members: [key],
  }));
  return own.length === ranked.length
    ? parts
    : [
        ...parts,
        { key: "rest", label: rest, members: ranked.slice(own.length) },
      ];
};

/** The models' parts of what was spent in `period`. */
const modelPartsOf = (period: UsePeriod): BarPart<Model>[] =>
  partsOf(
    MODELS,
    (model) => period.models[model].spend,
    modelWords,
    "Other models"
  );

/** The uses' parts of what was spent in `period`. */
const purposePartsOf = (period: UsePeriod): BarPart<Purpose>[] =>
  partsOf(
    PURPOSES,
    (purpose) => period.purposes[purpose].spend,
    purposeWords,
    "Other uses"
  );

/** The choice of month: every month together, or one of them, the latest first. */
const MonthChoice = ({
  months,
  value,
  onChange,
}: {
  months: readonly string[];
  value: string;
  onChange: (value: string) => void;
}) => (
  <Choice
    items={[
      { value: allMonths, label: "All time" },
      ...months.toReversed().map((month) => ({
        value: month,
        label: formatMonth(month),
      })),
    ]}
    label="Period"
    onValueChange={onChange}
    size="sm"
    style={styles.month}
    value={value}
  />
);

/** What the bars are split by, as the choice beside them says it. */
const SplitToggle = ({
  value,
  onChange,
}: {
  value: Split;
  onChange: (value: Split) => void;
}) => (
  <ToggleGroup
    aria-label="Group cost chart by"
    onValueChange={(next) => {
      // A press on the pressed one keeps it: one of the two is always shown.
      if (next[0] === "model" || next[0] === "purpose") {
        onChange(next[0]);
      }
    }}
    size="sm"
    value={[value]}
  >
    <ToggleGroupItem value="model">By model</ToggleGroupItem>
    <ToggleGroupItem value="purpose">By use</ToggleGroupItem>
  </ToggleGroup>
);

/** One part of the bars, with what one month's or one day's use of it cost. */
interface Series {
  key: string;
  label: string;
  inMonth: (each: Usage["months"][number]) => number;
  onDay: (each: Usage["days"][number]) => number;
}

/** The bars' parts, split by model or by use, as `period` ranks them. */
const seriesOf = (split: Split, period: UsePeriod): Series[] =>
  split === "model"
    ? modelPartsOf(period).map(({ key, label, members }) => ({
        key,
        label,
        inMonth: (each) => sumOf(members, (model) => each.models[model].spend),
        onDay: (each) => sumOf(members, (model) => each.models[model]),
      }))
    : purposePartsOf(period).map(({ key, label, members }) => ({
        key,
        label,
        inMonth: (each) =>
          sumOf(members, (purpose) => each.purposes[purpose].spend),
        onDay: (each) => sumOf(members, (purpose) => each.purposes[purpose]),
      }));

/** The month before `month` ("2026-01" before "2026-02"). */
const monthBefore = (month: string): string => {
  const [year = 0, number = 1] = month.split("-").map(Number);
  const at = new Date(Date.UTC(year, number - 2, 1));
  return at.toISOString().slice(0, 7);
};

/**
 * Every day of `month` up to `until` (the day the view is counted to), in
 * order: a day nothing was used on is still a day on the axis.
 */
const daysOf = (month: string, until: string): string[] => {
  const [year = 0, number = 1] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from(
    { length: last },
    (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`
  ).filter((day) => day <= until);
};

/**
 * What was spent over time, as bars split by model or by use: month by
 * month over everything so far, with the line the contract covers; else
 * every day of one month, up to the day the view is counted to, a day
 * nothing was used on standing at nothing. Each point is named as people
 * read it ("Oct 2026", "2 Nov"), so the tooltip and the table a screen
 * reader reads say it whole.
 */
const OverTime = ({
  month,
  monthly,
  split,
  covered,
  period,
}: {
  /** The month shown day by day, when it is not month by month. */
  month: string;
  /** Month by month: every month together, while there is more than one. */
  monthly: boolean;
  split: Split;
  covered: number | null;
  period: UsePeriod;
}) => {
  const { view } = useOrganization();
  const { usage } = view;
  const series = seriesOf(split, period);
  const byDay = new Map(usage.days.map((each) => [each.day, each]));
  // One row a bar: when it is, and what each part cost then.
  const data: Record<string, string | number>[] = monthly
    ? usage.months.map((each) => ({
        at: formatMonth(each.month),
        ...Object.fromEntries(
          series.map((one) => [one.key, one.inMonth(each)])
        ),
      }))
    : daysOf(month, view.asOf.slice(0, 10)).map((day) => {
        const each = byDay.get(day);
        return {
          at: formatDay(day),
          ...Object.fromEntries(
            series.map((one) => [
              one.key,
              each === undefined ? 0 : one.onDay(each),
            ])
          ),
        };
      });
  const spentAt = data.map((row) => ({
    at: String(row.at),
    spend: sumOf(series, (one) => Number(row[one.key] ?? 0)),
  }));
  let most: (typeof spentAt)[number] | undefined;
  for (const row of spentAt) {
    if (most === undefined || row.spend > most.spend) {
      most = row;
    }
  }
  const line = monthly ? covered : null;
  return (
    <ChartContainer
      aria-label={
        monthly
          ? "Monthly estimated AI cost"
          : `Daily estimated AI cost in ${formatMonth(month)}`
      }
      config={Object.fromEntries(
        series.map(({ key, label }) => [key, { label }])
      )}
      data={data}
      summary={
        most === undefined || most.spend === 0
          ? "No recorded spend."
          : `Highest spend: ${euro(most.spend)} ${monthly ? "in" : "on"} ${most.at}.`
      }
      xKey="at"
      xLabel={monthly ? "Month" : "Day"}
    >
      <ChartGrid />
      <ChartXAxis />
      <ChartYAxis valueFormatter={(value) => euros(Number(value))} width={56} />
      {series.map(({ key }) => (
        <ChartBar dataKey={key} key={key} stackId="spend" />
      ))}
      {line === null ? null : (
        <ChartReferenceLine y={line}>Contract</ChartReferenceLine>
      )}
      <ChartTooltip valueFormatter={euro} />
      <ChartLegend />
    </ChartContainer>
  );
};

/** A use's tokens and minutes by voice, in a line; empty where it took neither. */
const takenLine = (use: Use): string => {
  const minutes = use.spoken + use.heard;
  return [
    use.tokensIn + use.tokensOut > 0
      ? `${shortCount(use.tokensIn)} input, ${shortCount(use.tokensOut)} output tokens`
      : "",
    minutes > 0 ? `${whole(minutes)} voice min` : "",
  ]
    .filter((line) => line !== "")
    .join(" · ");
};

/**
 * Parts of one whole side by side, as one bar: each as wide as its share,
 * in its tone. An SVG, so the widths need no inline style.
 */
const ShareBar = ({
  parts,
}: {
  parts: { key: string; share: number; tone: number }[];
}) => {
  const at = parts.map((_, index) =>
    sumOf(parts.slice(0, index), (part) => part.share)
  );
  return (
    <svg aria-hidden {...stylex.props(styles.bar)}>
      {parts.map((part, index) => (
        <rect
          {...stylex.props(toneAt(part.tone), styles.part)}
          height="100%"
          key={part.key}
          rx="2"
          strokeWidth="2"
          width={`${part.share * 100}%`}
          x={`${(at[index] ?? 0) * 100}%`}
        />
      ))}
    </svg>
  );
};

/**
 * Each use of AI that took something, a row each: what it cost, which
 * models did it and their shares, in the tones the bars split by model
 * draw them, and the tokens and minutes by voice it took. A use only on a
 * model without a price says so, and still shows what it took.
 */
const WhichModel = ({ period }: { period: UsePeriod }) => {
  const modelParts = modelPartsOf(period);
  const toneOf = (model: Model): number =>
    Math.max(
      0,
      modelParts.findIndex((part) => part.members.includes(model))
    );
  const purposes = PURPOSES.filter((purpose) =>
    taken(period.purposes[purpose])
  );
  return (
    <ItemGroup aria-labelledby="which-model" separated>
      {purposes.map((purpose) => {
        const use = period.purposes[purpose];
        const of = use.spend;
        const models = MODELS.filter(
          (model) => period.matrix[purpose][model].spend > 0
        );
        const line = takenLine(use);
        return (
          <Item key={purpose}>
            <ItemContent>
              <ItemTitle>{purposeWords[purpose]}</ItemTitle>
              {of > 0 && taken(period.matrix[purpose].other) ? (
                <ItemDescription>
                  Partial cost. Some models have no price.
                </ItemDescription>
              ) : null}
              {line === "" ? null : <ItemDescription>{line}</ItemDescription>}
              {models.length === 0 ? null : (
                <span {...stylex.props(styles.shares)}>
                  <ShareBar
                    parts={models.map((model) => ({
                      key: model,
                      share: period.matrix[purpose][model].spend / of,
                      tone: toneOf(model),
                    }))}
                  />
                  <span {...stylex.props(styles.models)}>
                    {models.map((model) => (
                      <span key={model} {...stylex.props(styles.model)}>
                        <span
                          aria-hidden
                          {...stylex.props(
                            styles.swatch,
                            toneAt(toneOf(model))
                          )}
                        />
                        {`${modelWords[model]} ${formatPercent(period.matrix[purpose][model].spend / of)}`}
                      </span>
                    ))}
                  </span>
                </span>
              )}
            </ItemContent>
            <ItemActions>
              <Text as="span" color={of === 0 ? "muted" : "default"}>
                <span {...stylex.props(styles.figure)}>
                  {/* Only a model without a price takes something for nothing. */}
                  {of > 0 ? euro(of) : "Not priced"}
                </span>
              </Text>
            </ItemActions>
          </Item>
        );
      })}
    </ItemGroup>
  );
};

/**
 * Each model that took anything in `period`, a row each, the costliest
 * first: what it read and wrote, its minutes by voice, and what that cost;
 * a model without a price says so rather than costing nothing.
 */
const ByModel = ({ period }: { period: UsePeriod }) => {
  const models = MODELS.filter((model) => taken(period.models[model])).toSorted(
    (one, other) => period.models[other].spend - period.models[one].spend
  );
  const total = period.total.spend;
  return (
    <>
      <ItemGroup
        style={styles.modelCards}
        aria-label="Model usage and cost"
        separated
      >
        {models.map((model) => {
          const use = period.models[model];
          const price =
            use.spend > 0 && total > 0
              ? `${euro(use.spend)} · ${formatPercent(use.spend / total)} of estimated cost`
              : "Not priced";
          return (
            <Item key={model}>
              <ItemContent>
                <ItemTitle>{modelWords[model]}</ItemTitle>
                <ItemDescription>
                  {[takenLine(use), price].filter(Boolean).join(" · ")}
                </ItemDescription>
              </ItemContent>
            </Item>
          );
        })}
      </ItemGroup>
      <Table
        style={styles.modelTable}
        aria-label="AI usage and estimated cost by model"
      >
        <TableHeader>
          <TableRow>
            <TableHead>Model</TableHead>
            <TableHead align="end">Input tokens</TableHead>
            <TableHead align="end">Output tokens</TableHead>
            <TableHead align="end">Voice min</TableHead>
            <TableHead align="end">Est. cost (EUR)</TableHead>
            <TableHead align="end">Share</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {models.map((model) => {
            const use = period.models[model];
            const minutes = use.spoken + use.heard;
            const tokens = use.tokensIn + use.tokensOut > 0;
            return (
              <TableRow key={model}>
                <TableCell rowHeader>{modelWords[model]}</TableCell>
                <TableCell align="end">
                  {tokens ? shortCount(use.tokensIn) : "None"}
                </TableCell>
                <TableCell align="end">
                  {tokens ? shortCount(use.tokensOut) : "None"}
                </TableCell>
                <TableCell align="end">
                  {minutes > 0 ? whole(minutes) : "None"}
                </TableCell>
                <TableCell align="end">
                  {use.spend > 0 ? euro(use.spend) : "Not priced"}
                </TableCell>
                <TableCell align="end">
                  {use.spend > 0 && total > 0
                    ? formatPercent(use.spend / total)
                    : "None"}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
};

/**
 * The month's spend against the month before, under its figure: none to
 * compare with before the first month anything was used.
 */
const changeLineOf = (
  spend: number,
  before: { month: string; spend: number } | null
): string | undefined => {
  if (before === null) {
    return "First month with usage";
  }
  const then = formatMonth(before.month);
  if (euro(spend) === euro(before.spend)) {
    return `Same as ${then}`;
  }
  if (before.spend === 0) {
    return `None in ${then}`;
  }
  return `${spend > before.spend ? "Up" : "Down"} from ${euro(before.spend)} in ${then}`;
};

/**
 * The month's spend against what the contract covers, as a figure: what
 * share of it the month took, or why there is nothing to measure it
 * against (the contract isn't known, isn't signed, or covers no AI).
 */
const ContractFigure = ({
  spend,
  month,
  partial,
}: {
  spend: number;
  month: string;
  partial: boolean;
}) => {
  const { view } = useOrganization();
  const { contract } = view;
  if (view.unknown.contract) {
    return (
      <MissingFigure
        label="Contract allowance"
        missing="Not known"
        why="Contract not recorded in workspace yet"
      />
    );
  }
  if (contract.status !== "signed") {
    return (
      <MissingFigure
        label="Contract allowance"
        missing="Not signed"
        why="No signed monthly allowance to compare against"
      />
    );
  }
  if (contract.aiIncluded <= 0) {
    return (
      <MissingFigure
        label="Contract allowance"
        missing="No AI included"
        why="Signed contract includes no monthly AI allowance"
      />
    );
  }
  const summary = allowanceUse(spend, contract.aiIncluded, partial);
  return (
    <Stat
      label="Contract allowance"
      value={summary.value}
      variant={summary.over ? "warning" : "default"}
      change={`${summary.detail} in ${formatMonth(month)}`}
    />
  );
};

/** Nothing used yet: what starts it, and the way to it. */
const NothingUsed = () => {
  const { admin } = useOrganization();
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia icon={sectionWords.usage.icon} />
        <EmptyTitle level={2}>No AI usage yet</EmptyTitle>
        <EmptyDescription>
          Usage starts once Stephen reviews the first conversation and grows
          with each interview.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link params={{ clientId: admin.client.id }} to={sectionTo.steps}>
            Open Steps
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
};

/** What a month took against the month before, with that month's spend; none before the first month with use. */
const beforeOf = (
  usage: Usage,
  month: string
): { month: string; spend: number } | null => {
  const first = usage.months[0]?.month;
  const previous = monthBefore(month);
  return first === undefined || previous < first
    ? null
    : {
        month: previous,
        spend:
          usage.months.find((each) => each.month === previous)?.use.spend ?? 0,
      };
};

/** What the contract covers of AI a month: none while it isn't known, isn't signed, or covers none. */
const coveredOf = ({ unknown, contract }: AdminView): number | null =>
  !unknown.contract && contract.status === "signed" && contract.aiIncluded > 0
    ? contract.aiIncluded
    : null;

/** The spend in short: a month against the one before and the contract, and everything so far. */
const Spend = ({
  month,
  choice,
}: {
  /** The month picked; none for everything so far. */
  month: string | null;
  choice: ReactNode;
}) => {
  const { view } = useOrganization();
  const { usage } = view;
  const covered = coveredOf(view);
  // The month the figures are about: the one picked, or the one the view
  // is counted to, which `thisMonth` is, used in or not.
  const shown = month ?? view.asOf.slice(0, 7);
  const selected = usageIn(usage, shown);
  const inMonth = selected.total;
  const partial = taken(selected.models.other);
  const partialTotal = taken(usage.models.other);
  const priorPartial = taken(usageIn(usage, monthBefore(shown)).models.other);
  const first = usage.months[0]?.month;
  const since = first === undefined ? undefined : `Since ${formatMonth(first)}`;
  const comparison = priorPartial
    ? "Previous estimate incomplete"
    : changeLineOf(inMonth.spend, beforeOf(usage, shown));
  const basis = partialTotal
    ? "Costs exclude unpriced models. Token counts include them."
    : "Estimates use sample prices.";
  return (
    <Part aria-labelledby="spend">
      <SectionHeader
        actions={choice}
        description={
          usage.counted
            ? `${basis} Earlier usage is inferred from activity.`
            : "Sample prices estimate costs for interviews, participants and workflow runs. These cover different activities from the USD budget."
        }
        id="spend"
        title="Estimated usage cost (EUR)"
        variant="group"
      />
      <StatGroup aria-label="Estimated AI cost summary" columns={3}>
        <Stat
          change={partial ? "Excludes unpriced usage" : comparison}
          label={formatMonth(shown)}
          value={
            partial && inMonth.spend === 0 ? "Not priced" : euro(inMonth.spend)
          }
          variant={
            covered !== null && inMonth.spend > covered ? "warning" : "default"
          }
        />
        <ContractFigure month={shown} partial={partial} spend={inMonth.spend} />
        <Stat
          change={partialTotal ? "Excludes unpriced usage" : since}
          label="Total to date"
          value={
            partialTotal && usage.total.spend === 0
              ? "Not priced"
              : euro(usage.total.spend)
          }
        />
      </StatGroup>
    </Part>
  );
};

/** What `period` took: its tokens and minutes by voice, each use with its models, and each model. */
const Took = ({ period, scope }: { period: UsePeriod; scope: string }) => {
  const minutes = period.total.spoken + period.total.heard;
  return (
    <Part aria-labelledby="which-model">
      <SectionHeader
        description={`Tokens, voice minutes, and estimated cost by activity and model ${scope}.${taken(period.models.other) ? " Cost shares exclude unpriced usage." : ""}`}
        id="which-model"
        size="sm"
        title="Usage breakdown"
        variant="group"
      />
      {taken(period.total) ? (
        <div {...stylex.props(styles.took)}>
          <StatGroup aria-label={`Usage summary ${scope}`} columns={2}>
            <Stat
              change={`${shortCount(period.total.tokensIn)} input, ${shortCount(period.total.tokensOut)} output`}
              label="Tokens"
              value={shortCount(period.total.tokensIn + period.total.tokensOut)}
            />
            <Stat
              change={`${whole(period.total.spoken)} spoken, ${whole(period.total.heard)} transcribed`}
              label="Voice minutes"
              value={minutes === 0 ? "None" : whole(minutes)}
            />
          </StatGroup>
          <WhichModel period={period} />
          <ByModel period={period} />
        </div>
      ) : (
        <EmptyPart>{`No AI usage recorded ${scope}.`}</EmptyPart>
      )}
    </Part>
  );
};

/**
 * What it took, what that cost and what did it, once anything is used:
 * the spend first (a month against the one before and the contract, and
 * everything so far), then the spend over time, then what it took by use
 * and by model. Everything so far, or one month alone.
 */
const Used = () => {
  const { view } = useOrganization();
  const { usage } = view;
  const [period, setPeriod] = useState(allMonths);
  const [split, setSplit] = useState<Split>("model");

  const month = period === allMonths ? null : period;
  const monthly = month === null && usage.months.length > 1;
  const now = usageIn(usage, month);
  const partial = taken(now.models.other);
  const covered = partial ? null : coveredOf(view);
  const allowance =
    covered !== null && monthly
      ? `Compared against the ${euros(covered)} monthly contract allowance.`
      : undefined;
  // Day by day: the month picked, or the one month there is.
  const daily = month ?? usage.months[0]?.month ?? view.asOf.slice(0, 7);

  return (
    <>
      <Spend
        choice={
          <MonthChoice
            months={usage.months.map((each) => each.month)}
            onChange={setPeriod}
            value={period}
          />
        }
        month={month}
      />

      {partial && now.total.spend === 0 ? null : (
        <Part aria-labelledby="over-time">
          <SectionHeader
            actions={<SplitToggle onChange={setSplit} value={split} />}
            description={
              partial
                ? "Estimated costs include only models with a price."
                : allowance
            }
            id="over-time"
            size="sm"
            title={
              monthly
                ? "Monthly estimated cost"
                : `Daily estimated cost in ${formatMonth(daily)}`
            }
            variant="group"
          />
          <OverTime
            covered={covered}
            month={daily}
            monthly={monthly}
            period={now}
            split={split}
          />
        </Part>
      )}

      <Took
        period={now}
        scope={month === null ? "to date" : `in ${formatMonth(month)}`}
      />
    </>
  );
};

/**
 * An organization's AI use: what it took, what that cost, and what did it;
 * then what Grasp's own AI features cost on Grasp's keys for it, from its
 * core's AI status (`aiStatus`, not awaited).
 */
export const AiUse = ({
  aiStatus,
}: {
  aiStatus: Promise<AiStatusReport | null>;
}) => {
  const { admin, view } = useOrganization();
  // Use a newer core counts under purposes this admin doesn't know: read,
  // and left out of every figure here, which says so.
  const leftOut = [
    ...new Set(admin.snapshot.usage.flatMap((day) => day.leftOut ?? [])),
  ];
  return (
    <div {...stylex.props(styles.parts)}>
      <GraspAiSettings
        clientId={admin.client.id}
        graspAi={admin.snapshot.graspAi}
      />
      {leftOut.length === 0 ? null : (
        <Alert variant="warning">
          <AlertDescription>
            {`This organization’s release counts AI use for purposes this admin doesn’t know yet (${leftOut.join(", ")}), so the figures below leave that use out. Deploy the current admin to see it.`}
          </AlertDescription>
        </Alert>
      )}
      {/* Nothing used is nothing counted: a model without a price adds tokens but no spend, and its use still shows. */}
      {taken(view.usage.total) ? <Used /> : <NothingUsed />}
      <OrganizationPlatformSpend status={aiStatus} />
    </div>
  );
};
