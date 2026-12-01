import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon, UsersIcon, ZapIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { formatDuration } from "../../format.ts";
import { markOf } from "./app-marks.ts";
import { useOps } from "./condition-panel.tsx";
import type { StepContent } from "./sample-content.ts";
import { wordsOf } from "./sample-lab.ts";
import type { AgentSpec, SampleRule, StepDetail } from "./sample-lab.ts";
import type { StepRun } from "./sample-runs.ts";
import { kindOf } from "./step-kinds.ts";

// A step's card on the canvas (concept/workflow-canvas only), after the
// clean cards Ruben pointed to: a head with the app's own mark (or the
// kind's icon) in its tile, the step's name, a quiet line under it with
// the app and the kind (or an agent's model), and one status at its end
// where there is one worth saying; then, inside, an inset panel with the
// step's real content from its last run: the email as it came in, what an
// agent chose and how sure it was, a condition's rule, who approves, what
// an action wrote. Compact cards keep only the head. Every card of a
// size is as tall as the next, so the canvas reads as one grid. Every
// part is Damsko's: Item with its media, actions and footer, IconTile,
// BrandIcon, Badge, Meter and its tokens.

const styles = stylex.create({
  // As wide as its slot, as tall as what it holds: the layout places it by its height as drawn.
  card: { display: "flex", width: "100%" },
  // A step a run failed at, waits on or is at, ringed in its status's
  // colour round the card's corner (as Damsko's Attachment rings a failed file).
  ring: { borderRadius: radius.xl, cornerShape: radius.shape },
  ringFailed: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.destructiveBorder}`,
  },
  ringRunning: { boxShadow: `0 0 0 ${size.ringWidth} ${colors.ring}` },
  ringWaiting: {
    boxShadow: `0 0 0 ${size.ringWidth} color-mix(in oklab, ${colors.warning} 60%, transparent)`,
  },
  // Its name on two lines at most, then an ellipsis; the full name is the card's label.
  title: {
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  // The inset panel: the step's content on the muted ground, as tall on every card.
  panel: {
    display: "grid",
    gridAutoRows: "max-content",
    alignContent: "start",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    padding: space["3"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // An agent's or an AI step's panel: a wash of the accent, as it thinks for itself.
  panelThinks: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 14%, ${colors.card})`,
  },
  // A line in the panel, cut at its end.
  line: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  strong: { fontWeight: font.weightMedium },
  // A pill's label and value, a little room between.
  pair: { display: "inline-flex", gap: space["1"], minWidth: 0 },
  muted: { color: colors.mutedForeground },
  mono: {
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // Facts as a row of soft pills that wraps; the panel cuts what does not fit.
  pills: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
  },
  // A row: its parts side by side, the last one pushed to the end.
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  end: { marginInlineStart: "auto", flexShrink: 0 },
  // A condition's rule: its parts on one line, wrapping between them as words do.
  rule: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
  },
  // The end: a pill on the line.
  endSlot: { display: "flex", justifyContent: "center", width: "100%" },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
    color: colors.foreground,
  },
});

const fill = stylex.create({
  it: { width: "100%" },
  // A pill no wider than its panel: a long value ends in an ellipsis.
  most: { maxWidth: "100%" },
});

/** What a card is given. */
export interface FlowCardProps {
  task: DiagramTask;
  detail: StepDetail | undefined;
  /** What it is set to, in the page's language. */
  settings: Readonly<Record<string, string>> | undefined;
  agent: AgentSpec | undefined;
  /** A condition's rule, for its rows. */
  rule: SampleRule | undefined;
  /** A condition's ways: each one's name and the step it goes to first. */
  ways: readonly { name: string; to: string }[];
  /** What it read or wrote in its last run, for its panel. */
  content: StepContent | undefined;
  /** How it went in the run looked at, or none. */
  run: StepRun | undefined;
  /** Only its head: the compact card, for a long workflow. */
  compact: boolean;
  selected: boolean;
  onSelect: (task: DiagramTask) => void;
}

/** How long a step took, as its status says it: under a second in ms. */
export const took = (ms: number, locale: string): string =>
  ms < 1000
    ? new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "millisecond",
        unitDisplay: "short",
      }).format(ms)
    : formatDuration(ms);

/** The one status at the head's end: the run's, else what is worth saying of it. */
const useStatus = () => {
  const { t, i18n } = useLingui();
  return (
    props: FlowCardProps
  ): { word: string; variant: BadgeVariant } | undefined => {
    const { run, detail } = props;
    if (run !== undefined) {
      if (run.total !== undefined) {
        const done = run.done ?? 0;
        const { total } = run;
        return { word: t`${done} of ${total}`, variant: "success" };
      }
      if (run.state === "reached") {
        const time = run.ms === undefined ? "" : took(run.ms, i18n.locale);
        return { word: t`✓ ${time}`, variant: "success" };
      }
      if (run.state === "running") {
        return { word: t`Running`, variant: "info" };
      }
      if (run.state === "waiting") {
        return { word: t`Waiting`, variant: "warning" };
      }
      if (run.state === "failed") {
        return { word: t`Failed`, variant: "destructive" };
      }
      return { word: t`Skipped`, variant: "default" };
    }
    if (detail?.missing === true) {
      return { word: t`Not connected`, variant: "warning" };
    }
    // A condition's ways show in its panel and on its lines: no count to repeat them.
    return undefined;
  };
};

/** The quiet line under its name: its app and its kind, or an agent's model. */
const useSubtitle = () => {
  const { t, i18n } = useLingui();
  return (props: FlowCardProps): string => {
    const { task, detail, agent } = props;
    const word = i18n._(kindOf(task).word);
    if (detail?.app !== undefined) {
      const app = detail.app.name;
      return t`${app} · ${word}`;
    }
    if (agent !== undefined) {
      const { model } = agent;
      return t`${word} · ${model}`;
    }
    if (detail?.uses !== undefined && detail.uses.length > 0) {
      const count = detail.uses.length;
      const apps = plural(count, {
        one: "# app",
        other: "# apps",
      });
      return t`${word} · ${apps}`;
    }
    return word;
  };
};

/** Its tile: the app's own mark where it works in one the canvas knows, else its kind's icon. */
const CardTile = ({
  icon,
  app,
  thinks,
}: {
  icon: IconData;
  app: string | undefined;
  thinks: boolean;
}) => {
  const mark = app === undefined ? undefined : markOf(app);
  return mark === undefined || app === undefined ? (
    <IconTile icon={icon} variant={thinks ? "tinted" : "default"} />
  ) : (
    <BrandIcon decorative logo={mark} name={app} tile />
  );
};

/** A label and its value as a soft pill: the label lighter, the value stronger. */
const Pill = ({ label, value }: { label: string; value: string }) => (
  <Badge size="sm" style={fill.most} variant="secondary">
    <span {...stylex.props(styles.pair)}>
      <span {...stylex.props(styles.muted)}>{label}</span>
      <span {...stylex.props(styles.strong, styles.line)}>{value}</span>
    </span>
  </Badge>
);

/** What it read or wrote, as soft pills. */
const Facts = ({
  facts,
}: {
  facts: readonly { label: string; value: string }[];
}) => (
  <span {...stylex.props(styles.pills)}>
    {facts.map((fact) => (
      <Pill key={fact.label} label={fact.label} value={fact.value} />
    ))}
  </span>
);

/** What an agent chose and how sure it was, then what it weighed, each with its share. */
const Choice = ({
  content,
}: {
  content: Extract<StepContent, { kind: "choice" }>;
}) => {
  const { t } = useLingui();
  const answer = wordsOf(content.answer);
  const score = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(content.score);
  return (
    <>
      <span {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.muted)}>{t`Chose`}</span>
        <span {...stylex.props(styles.strong, styles.line)}>{answer}</span>
        <span {...stylex.props(styles.end)}>
          <Badge size="sm" variant="secondary">
            {score}
          </Badge>
        </span>
      </span>
      {/* What else it weighed, each with its share: the choice itself is said above. */}
      {content.options.slice(0, 3).flatMap((option) => {
        const name = wordsOf(option.name);
        if (name === answer) {
          return [];
        }
        return [
          <Meter key={name} size="sm" value={Math.round(option.score * 100)}>
            <MeterLabel>{name}</MeterLabel>
            <MeterValue />
          </Meter>,
        ];
      })}
    </>
  );
};

/** A condition's rule as rows: Als, the field, how it is compared, the value. */
const RuleRows = ({
  rule,
  ways,
}: {
  rule: SampleRule | undefined;
  ways: readonly { name: string; to: string }[];
}) => {
  const { t } = useLingui();
  const ops = useOps();
  if (rule === undefined) {
    return (
      <>
        {ways.slice(0, 3).map((way) => (
          <span key={way.name} {...stylex.props(styles.row)}>
            <Badge size="sm" variant="warning">
              {way.name}
            </Badge>
            <span {...stylex.props(styles.line)}>{way.to}</span>
          </span>
        ))}
      </>
    );
  }
  const op = ops[rule.op];
  const first = ways[0]?.to;
  return (
    <>
      {/* One readable row: Als, the field, how it compares, the value; it wraps as a sentence does. */}
      <span {...stylex.props(styles.rule)}>
        <Badge size="sm" variant="warning">
          {t({ message: "If", context: "a condition's first rule" })}
        </Badge>
        <span {...stylex.props(styles.mono)}>{rule.field}</span>
        <span {...stylex.props(styles.muted)}>{op.label}</span>
        {rule.value === undefined ? null : (
          <span {...stylex.props(styles.mono, styles.strong)}>
            {rule.value}
          </span>
        )}
      </span>
      {first === undefined ? null : (
        <span {...stylex.props(styles.row, styles.muted)}>
          <span {...stylex.props(styles.line)}>{t`Then ${first}`}</span>
        </span>
      )}
    </>
  );
};

/** Who approves and what they are asked. */
const Approval = ({
  who,
  question,
}: {
  who: string;
  question: string | undefined;
}) => (
  <>
    <span {...stylex.props(styles.row)}>
      <Icon icon={UsersIcon} />
      <span {...stylex.props(styles.strong, styles.line)}>{who}</span>
    </span>
    {question === undefined ? null : (
      <span {...stylex.props(styles.muted, styles.line)}>{question}</span>
    )}
  </>
);

/** The panel's words from the step's last run: a choice, a message or values. */
const ContentBody = ({ content }: { content: StepContent }) => {
  if (content.kind === "choice") {
    return <Choice content={content} />;
  }
  if (content.kind === "message") {
    // A message's one fact (who sent it) under its words: the panel holds three lines.
    const facts = content.facts.slice(0, 1).map((fact) => ({
      label: wordsOf(fact.label),
      value: wordsOf(fact.value),
    }));
    return (
      <>
        <span {...stylex.props(styles.strong, styles.line)}>
          {wordsOf(content.subject)}
        </span>
        <span {...stylex.props(styles.muted, styles.line)}>
          {wordsOf(content.body)}
        </span>
        <Facts facts={facts} />
      </>
    );
  }
  if (content.kind === "facts") {
    return (
      <Facts
        facts={content.facts.map((fact) => ({
          label: wordsOf(fact.label),
          value: wordsOf(fact.value),
        }))}
      />
    );
  }
  return null;
};

/** The panel's words: the step's content, else what its settings say. */
const PanelBody = (props: FlowCardProps) => {
  const { t } = useLingui();
  const { task, content, settings, detail, rule, ways } = props;
  if (task.kind === "if") {
    return <RuleRows rule={rule} ways={ways} />;
  }
  if (task.kind === "decide" && detail?.who !== undefined) {
    return <Approval question={settings?.question} who={wordsOf(detail.who)} />;
  }
  if (content !== undefined) {
    return <ContentBody content={content} />;
  }
  if (task.kind === "forEach" && detail?.over !== undefined) {
    const over = wordsOf(detail.over);
    return <span {...stylex.props(styles.line)}>{t`For ${over}`}</span>;
  }
  if (detail?.waits !== undefined) {
    const waits = wordsOf(detail.waits);
    const event = settings?.event;
    return (
      <>
        {event === undefined ? null : (
          <span {...stylex.props(styles.strong, styles.line)}>{event}</span>
        )}
        <span {...stylex.props(styles.muted)}>{t`At most ${waits}`}</span>
      </>
    );
  }
  const said =
    settings?.action ?? settings?.instructions ?? settings?.reason ?? "";
  return <span {...stylex.props(styles.muted)}>{said}</span>;
};

/** A step's card: its head, and unless compact the panel with its content. */
export const FlowCard = (props: FlowCardProps) => {
  const { i18n } = useLingui();
  const statusOf = useStatus();
  const subtitleOf = useSubtitle();
  const { task, selected, onSelect, compact, detail } = props;
  const kind = kindOf(task);
  const status = statusOf(props);
  const thinks = task.kind === "agent" || task.kind === "generate";
  return (
    <span
      data-node={task.id}
      {...stylex.props(
        styles.card,
        styles.ring,
        props.run?.state === "failed" && styles.ringFailed,
        props.run?.state === "waiting" && styles.ringWaiting,
        props.run?.state === "running" && styles.ringRunning
      )}
    >
      <Item
        active={selected}
        onClick={() => {
          onSelect(task);
        }}
        style={fill.it}
        variant="outline"
      >
        <ItemMedia align="start">
          <CardTile app={detail?.app?.name} icon={kind.icon} thinks={thinks} />
        </ItemMedia>
        <ItemContent>
          {/* Its name is the card's press (Damsko's ItemTitle carries it). */}
          <ItemTitle>
            <span {...stylex.props(styles.title)}>
              {task.label ?? i18n._(kind.word)}
            </span>
          </ItemTitle>
          {/* Its app and kind, and at its end the one status: on one line, so every head is one height. */}
          <ItemDescription>
            <span {...stylex.props(styles.row)}>
              <Text color="muted" size="sm" truncate>
                {subtitleOf(props)}
              </Text>
              {status === undefined ? null : (
                <span {...stylex.props(styles.end)}>
                  <Badge size="sm" variant={status.variant}>
                    {status.word}
                  </Badge>
                </span>
              )}
            </span>
          </ItemDescription>
        </ItemContent>
        {compact ? null : (
          <ItemFooter>
            <span {...stylex.props(styles.panel, thinks && styles.panelThinks)}>
              <PanelBody {...props} />
            </span>
          </ItemFooter>
        )}
      </Item>
    </span>
  );
};

/** Where the workflow starts: its trigger's card, with what came in last in its panel. */
export const StartCard = ({
  title,
  kind,
  content,
  compact,
}: {
  title: ReactNode;
  kind: string;
  content: StepContent | undefined;
  compact: boolean;
}) => (
  <span data-node="start" {...stylex.props(styles.card)}>
    <Item style={fill.it} variant="outline">
      <ItemMedia align="start">
        <IconTile icon={ZapIcon} variant="tinted" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span {...stylex.props(styles.title)}>{title}</span>
        </ItemTitle>
        <ItemDescription>
          <Text color="muted" size="sm" truncate>
            {kind}
          </Text>
        </ItemDescription>
      </ItemContent>
      {compact || content?.kind !== "message" ? null : (
        <ItemFooter>
          <span {...stylex.props(styles.panel)}>
            <span {...stylex.props(styles.strong, styles.line)}>
              {wordsOf(content.subject)}
            </span>
            <span {...stylex.props(styles.muted, styles.line)}>
              {wordsOf(content.body)}
            </span>
            <Facts
              facts={content.facts.slice(0, 1).map((fact) => ({
                label: wordsOf(fact.label),
                value: wordsOf(fact.value),
              }))}
            />
          </span>
        </ItemFooter>
      )}
    </Item>
  </span>
);

/** Where it ends: a small pill on the line. */
export const EndPill = ({ title }: { title: ReactNode }) => (
  <span {...stylex.props(styles.endSlot)}>
    <span data-node="end" {...stylex.props(styles.pill)}>
      <Icon icon={CheckIcon} />
      <Text size="sm" weight="medium">
        {title}
      </Text>
    </span>
  </span>
);
