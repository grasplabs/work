import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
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
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, Icon, SparklesIcon, ZapIcon } from "@grasp-os/ui/lib/icons";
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
import { toneVars } from "./canvas.stylex.ts";
import { Pill } from "./card-pill.tsx";
import type { PillTone } from "./card-pill.tsx";
import { useOps } from "./condition-panel.tsx";
import type { StepContent } from "./sample-content.ts";
import { wordsOf } from "./sample-lab.ts";
import type { AgentSpec, SampleRule, StepDetail } from "./sample-lab.ts";
import type { StepRun } from "./sample-runs.ts";
import { kindOf } from "./step-kinds.ts";

// A step's card on the canvas (concept/workflow-canvas only), the one the
// card lab (`?v=lab`) shows in every type, treatment and state.
//
// A head: the app's own mark in its tile (its initials on a quiet tile
// where Grasp has no mark), else the kind's icon, a person's face for an
// approval and the pane of light for what starts the workflow; the step's
// name on up to two lines; a quiet line with the app and the kind, or an
// agent's model, with one status beside it, only when something is worth
// saying. Every mark is centred on the whole block of words beside it.
//
// Then what it holds, in one of three treatments to compare:
//   quiet   no panel: its quiet line says the first thing it holds.
//   tinted  the card's ground washed in its kind's tone, what it holds on it.
//   panel   a white card, what it holds in a quiet inset panel (the default).
//
// Each kind is known by its shape as well as its icon: an agent's card is
// always washed in the accent; a repeat stands on a stack of cards; a
// condition's ways stand side by side at its foot, as its lines leave it;
// a wait is a short card, only its head; the end is a pill.
//
// Three text styles, all Damsko's: the name (text-sm, medium), the words
// (text-sm, regular, ink or muted) and the pills' (text-xs, the Badge's);
// a rule's fields are in the mono face. Every value is a token.

/** How a card holds what it holds, to compare (the card lab's switch). */
export type CardTreatment = "quiet" | "tinted" | "panel";

/** How a card stands: set up or not, picked, in a run, or waiting for its data. */
export type CardState =
  | "draft"
  | "ready"
  | "missing"
  | "selected"
  | "running"
  | "done"
  | "waiting"
  | "failed"
  | "skipped"
  | "readonly"
  | "loading";

const styles = stylex.create({
  // As wide as its slot, as tall as what it holds: the layout places it by its height as drawn.
  card: {
    position: "relative",
    display: "flex",
    width: "100%",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
  // A ring in its state's colour round the card's own corner.
  ringFailed: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.destructiveBorder}`,
  },
  // Picked: the focus ring's colour round a white card, no fill.
  ringSelected: { boxShadow: `0 0 0 ${size.ringWidth} ${colors.ring}` },
  // Running: a ring in the accent, its own, and its status turning.
  ringRunning: {
    boxShadow: `0 0 0 ${size.ringWidth} color-mix(in oklab, ${colors.mintDeep} 70%, transparent)`,
  },
  // A card waiting for its data keeps its frame: the card's ground and edge.
  frame: { backgroundColor: colors.card, boxShadow: size.borderStrong },
  // The panel's placeholder, as tall as two rows of what it will hold.
  skeleton: {
    width: "100%",
    height: `calc(${font.textSmLine} * 2 + ${space["3"]} * 2)`,
  },
  ringWaiting: {
    boxShadow: `0 0 0 ${size.ringWidth} color-mix(in oklab, ${colors.warning} 40%, transparent)`,
  },
  // Not set up yet: a dashed edge round the card's ground.
  draft: {
    backgroundColor: colors.card,
    outlineWidth: size.hairline,
    outlineStyle: "dashed",
    outlineColor: colors.borderStrongColor,
    outlineOffset: `calc(-1 * ${size.hairline})`,
  },
  skipped: { opacity: size.opacityDisabled },
  // The tinted treatment, and an agent's card in every treatment: a wash of
  // its kind's tone over the card's ground, its hairline kept.
  wash: {
    backgroundColor: `color-mix(in oklab, ${toneVars.tone} 9%, ${colors.card})`,
    boxShadow: size.borderStrong,
  },
  toneMint: { [toneVars.tone]: colors.mint },
  toneWarning: { [toneVars.tone]: colors.warning },
  toneInfo: { [toneVars.tone]: colors.info },
  toneDestructive: { [toneVars.tone]: colors.destructive },
  toneNeutral: { [toneVars.tone]: colors.mutedForeground },
  // A repeat stands on a stack: two cards' edges under its own.
  // Two cards' edges under it, each a little narrower, in the border's colour: a stack, read at a
  // glance. Drawn as shadows past its foot, into the gap under it: the card is no taller.
  stack: {
    boxShadow: [
      `0 ${space["2"]} 0 calc(-1 * ${space["1"]}) ${colors.card}`,
      `0 ${space["2"]} 0 calc(${size.hairline} - ${space["1"]}) ${colors.borderStrongColor}`,
      `0 ${space["4"]} 0 calc(-1 * ${space["2"]}) ${colors.card}`,
      `0 ${space["4"]} 0 calc(${size.hairline} - ${space["2"]}) ${colors.borderStrongColor}`,
    ].join(", "),
  },

  // Its name on two lines at most, then an ellipsis.
  title: {
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  // What it holds: rows a gap apart, in the words' style.
  holds: {
    display: "grid",
    gridAutoRows: "max-content",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // The panel treatment: the rows in a quiet inset panel.
  panel: {
    padding: space["3"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
  },
  // A thinking step's panel: a wash of the accent.
  panelThinks: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 12%, ${colors.card})`,
  },
  line: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  strong: { fontWeight: font.weightMedium },
  muted: { color: colors.mutedForeground },
  failed: { color: colors.destructive },
  mono: {
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // Pills in a row that wraps.
  pills: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
  },
  // The quiet line and the status beside it: the status follows the words, never pushed to the far edge.
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  keep: { flexShrink: 0 },
  end: { marginInlineStart: "auto", flexShrink: 0 },
  // Under the head's words, where they start: past the tile and the gap after it.
  under: { paddingInlineStart: `calc(${size.iconTile} + ${space["4"]})` },
  // A condition's rule: its parts on one line, wrapping between them as words do.
  rule: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
  },
  // A condition's ways at its foot, side by side, as its lines leave it.
  ways: {
    display: "grid",
    gridAutoColumns: "minmax(0, 1fr)",
    gridAutoFlow: "column",
    gap: space["2"],
    width: "100%",
  },
  // Only the way's name, in the middle of its box, the step it goes to on its line.
  wayLabel: { justifyItems: "center" },
  way: {
    display: "grid",
    alignContent: "start",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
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

const fill = stylex.create({ it: { width: "100%" } });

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
  /** How it holds what it holds; the panel unless the lab says otherwise. */
  treatment?: CardTreatment;
  /** A state the lab shows it in, whatever its run and settings say. */
  state?: CardState;
  /** A condition's ways at its foot: each way's name and where it goes, or the names alone. */
  waysLook?: "full" | "labels";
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

/** How it stands: what the lab says, else its run, its account and its settings. */
export const stateOf = (props: FlowCardProps): CardState => {
  const { state, run, detail, selected, settings } = props;
  if (state !== undefined) {
    return state;
  }
  if (run !== undefined) {
    const states: Record<StepRun["state"], CardState> = {
      reached: "done",
      running: "running",
      waiting: "waiting",
      failed: "failed",
      skipped: "skipped",
    };
    return states[run.state];
  }
  if (detail?.missing === true) {
    return "missing";
  }
  if (selected) {
    return "selected";
  }
  const set = Object.values(settings ?? {});
  return set.length > 0 && set.every((value) => value === "")
    ? "draft"
    : "ready";
};

/** The one status beside the quiet line, only when something is worth saying. */
const useStatus = () => {
  const { t, i18n } = useLingui();
  return (
    props: FlowCardProps,
    state: CardState
  ): { word: string; tone: PillTone; turning?: boolean } | undefined => {
    const { run } = props;
    if (state === "done") {
      if (run?.total === 0) {
        return { word: t`No items yet`, tone: "default" };
      }
      if (run?.total !== undefined) {
        const done = run.done ?? 0;
        const { total } = run;
        return { word: t`${done} of ${total}`, tone: "success" };
      }
      const time = took(run?.ms ?? 318, i18n.locale);
      return { word: t`✓ ${time}`, tone: "success" };
    }
    const words: Partial<
      Record<CardState, { word: string; tone: PillTone; turning?: boolean }>
    > = {
      running: { word: t`Running`, tone: "info", turning: true },
      waiting: { word: t`Waiting`, tone: "warning" },
      failed: { word: t`Failed`, tone: "destructive" },
      skipped: { word: t`Skipped`, tone: "default" },
      missing: { word: t`Not connected`, tone: "warning" },
      draft: {
        word: t({ message: "To set up", context: "a step not set up yet" }),
        tone: "default",
      },
    };
    return words[state];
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
    if (detail?.waits !== undefined) {
      const waits = wordsOf(detail.waits);
      return t`${word} · at most ${waits}`;
    }
    if (detail?.who !== undefined) {
      const who = wordsOf(detail.who);
      return t`${word} · ${who}`;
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

/** A kind's tone, for its wash. */
const toneOf = (kind: string) => {
  if (kind === "agent" || kind === "generate") {
    return styles.toneMint;
  }
  if (kind === "if") {
    return styles.toneWarning;
  }
  if (kind === "decide") {
    return styles.toneInfo;
  }
  return kind === "raise" ? styles.toneDestructive : styles.toneNeutral;
};

/**
 * Its tile: an approval's person, the app's own mark (its initials on a
 * quiet tile where Grasp has no mark), else its kind's icon.
 */
const CardTile = ({
  icon,
  app,
  who,
  thinks,
}: {
  icon: IconData;
  app: string | undefined;
  who: string | undefined;
  thinks: boolean;
}) => {
  if (who !== undefined) {
    return (
      <Avatar decorative name={who}>
        <AvatarFallback />
      </Avatar>
    );
  }
  if (app !== undefined) {
    return <BrandIcon decorative logo={markOf(app)} name={app} tile />;
  }
  return <IconTile icon={icon} variant={thinks ? "tinted" : "default"} />;
};

/** What it read or wrote, as pills: a quiet label and its value. */
const Facts = ({
  facts,
}: {
  facts: readonly { label: string; value: string }[];
}) => (
  <span {...stylex.props(styles.pills)}>
    {facts.map((fact) => (
      <Pill key={fact.label} value={fact.value}>
        {fact.label}
      </Pill>
    ))}
  </span>
);

/** What an agent chose and how sure it was, then what else it weighed. */
const Choice = ({
  content,
}: {
  content: Extract<StepContent, { kind: "choice" }>;
}) => {
  const { t, i18n } = useLingui();
  const answer = wordsOf(content.answer);
  const score = new Intl.NumberFormat(i18n.locale, {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(content.score);
  return (
    <>
      <span {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.muted)}>{t`Chose`}</span>
        <span {...stylex.props(styles.strong, styles.line)}>{answer}</span>
        <span {...stylex.props(styles.end)}>
          <Pill tone="info">{score}</Pill>
        </span>
      </span>
      {content.options.slice(0, 3).flatMap((option) => {
        const name = wordsOf(option.name);
        return name === answer
          ? []
          : [
              <Meter
                key={name}
                size="sm"
                value={Math.round(option.score * 100)}
              >
                <MeterLabel>{name}</MeterLabel>
                <MeterValue />
              </Meter>,
            ];
      })}
    </>
  );
};

/** A condition's rule as one row: Als, the field, how it compares, the value. */
const Rule = ({ rule }: { rule: SampleRule }) => {
  const { t } = useLingui();
  const ops = useOps();
  return (
    <span {...stylex.props(styles.rule)}>
      <Pill tone="warning">
        {t({ message: "If", context: "a condition's first rule" })}
      </Pill>
      <span {...stylex.props(styles.mono)}>{rule.field}</span>
      <span {...stylex.props(styles.muted)}>{ops[rule.op].label}</span>
      {rule.value === undefined ? null : (
        <span {...stylex.props(styles.mono, styles.strong)}>{rule.value}</span>
      )}
    </span>
  );
};

/** An agent's apps and model, as pills led by their marks. */
const Uses = ({
  uses,
  model,
}: {
  uses: readonly string[];
  model: string | undefined;
}) => (
  <span {...stylex.props(styles.pills)}>
    {uses.map((app) => {
      const logo = markOf(app);
      return (
        <Pill
          key={app}
          lead={logo === undefined ? undefined : { logo, name: app }}
        >
          {app}
        </Pill>
      );
    })}
    {model === undefined ? null : (
      <Pill lead={{ icon: SparklesIcon }}>{model}</Pill>
    )}
  </span>
);

/** What its last run read or wrote: a choice, a message or values. */
const Content = ({ content }: { content: StepContent }) => {
  if (content.kind === "choice") {
    return <Choice content={content} />;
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
  const [first] = content.facts;
  return (
    <>
      <span {...stylex.props(styles.strong, styles.line)}>
        {wordsOf(content.subject)}
      </span>
      <span {...stylex.props(styles.muted, styles.line)}>
        {wordsOf(content.body)}
      </span>
      {first === undefined ? null : (
        <Facts
          facts={[{ label: wordsOf(first.label), value: wordsOf(first.value) }]}
        />
      )}
    </>
  );
};

/** The words of what it holds when its last run says nothing: what it is set to. */
const Setting = (props: FlowCardProps) => {
  const { t } = useLingui();
  const { task, settings, detail, rule } = props;
  if (task.kind === "if") {
    if (rule !== undefined) {
      return <Rule rule={rule} />;
    }
    return settings?.condition === undefined ? null : (
      <span {...stylex.props(styles.muted)}>{settings.condition}</span>
    );
  }
  if (task.kind === "decide" && settings?.question !== undefined) {
    return <span>{settings.question}</span>;
  }
  if (task.kind === "forEach" && detail?.over !== undefined) {
    const over = wordsOf(detail.over);
    return <span>{t`For ${over}`}</span>;
  }
  const said = settings?.action ?? settings?.instructions ?? settings?.reason;
  return said === undefined || said === "" ? null : (
    <span {...stylex.props(styles.muted)}>{said}</span>
  );
};

/** The rows of what it holds: why it failed, its last run's content, its setting, an agent's apps. */
const Holds = (props: FlowCardProps & { reason: string | undefined }) => {
  const { t } = useLingui();
  const { task, content, detail, agent, reason } = props;
  const told = task.kind !== "if" && task.kind !== "decide";
  const uses =
    task.kind === "agent" &&
    (detail?.uses !== undefined || agent !== undefined);
  const main =
    told && content !== undefined ? (
      <Content content={content} />
    ) : (
      <Setting {...props} />
    );
  // Not set up yet: nothing to show but where to set it up.
  if (stateOf(props) === "draft") {
    return (
      <span {...stylex.props(styles.muted)}>
        {t`Open it to say what it does.`}
      </span>
    );
  }
  return (
    <>
      {reason === undefined ? null : (
        <span {...stylex.props(styles.failed)}>{reason}</span>
      )}
      {main}
      {uses ? <Uses model={agent?.model} uses={detail?.uses ?? []} /> : null}
    </>
  );
};

/** A quiet treatment's one line: the first thing it holds, in words. */
const summaryOf = (props: FlowCardProps): string | undefined => {
  const { content, settings, rule } = props;
  if (rule !== undefined) {
    const value = rule.value === undefined ? "" : ` ${rule.value}`;
    return `${rule.field}${value}`;
  }
  if (content?.kind === "message") {
    return wordsOf(content.subject);
  }
  if (content?.kind === "choice") {
    return wordsOf(content.answer);
  }
  if (content?.kind === "facts") {
    const [first] = content.facts;
    return first === undefined
      ? undefined
      : `${wordsOf(first.label)} ${wordsOf(first.value)}`;
  }
  return settings?.question ?? settings?.action ?? settings?.condition;
};

/** A condition's ways at its foot, side by side: each one's name and where it goes. */
const Ways = ({
  ways,
  look,
}: {
  ways: readonly { name: string; to: string }[];
  look: "full" | "labels";
}) => (
  <span {...stylex.props(styles.ways)}>
    {ways.map((way) =>
      look === "labels" ? (
        <span key={way.name} {...stylex.props(styles.way, styles.wayLabel)}>
          <Text color="muted" size="sm" truncate>
            {way.name}
          </Text>
        </span>
      ) : (
        <span key={way.name} {...stylex.props(styles.way)}>
          <Text color="muted" size="sm" truncate>
            {way.name}
          </Text>
          {/* Where it goes first, whole, on two lines at most. */}
          <span {...stylex.props(styles.title)}>{way.to}</span>
        </span>
      )
    )}
  </span>
);

/** What a run looked at says went wrong, in plain words. */
const useReason = () => {
  const { t } = useLingui();
  return (props: FlowCardProps, state: CardState): string | undefined => {
    if (state !== "failed") {
      return undefined;
    }
    const app = props.run?.error?.notConnected ?? props.detail?.app?.name;
    return app === undefined
      ? t`This step stopped the run.`
      : t`${app} is not connected.`;
  };
};

/** A step's card: its head, and unless compact what it holds, in its treatment. */
/** The card's frame: its kind's tone, its wash, its shape and its state's ring. */
const frameOf = (kind: string, state: CardState, washed: boolean) => [
  styles.card,
  toneOf(kind),
  washed && styles.wash,
  state === "draft" && styles.draft,
  kind === "forEach" && styles.stack,
  state === "failed" && styles.ringFailed,
  state === "waiting" && styles.ringWaiting,
  state === "running" && styles.ringRunning,
  state === "selected" && styles.ringSelected,
  state === "skipped" && styles.skipped,
];

/** The approver a decision's card shows as its face. */
const whoOf = (props: FlowCardProps): string | undefined =>
  props.task.kind === "decide" ? props.detail?.person : undefined;

/** Whether a card has anything to hold under its head: never an empty panel. */
const holdsSomething = (
  props: FlowCardProps,
  reason: string | undefined
): boolean => {
  const { task, content, settings, detail, rule, agent } = props;
  const said = settings?.action ?? settings?.instructions ?? settings?.reason;
  const told = task.kind !== "if" && task.kind !== "decide";
  return [
    reason !== undefined,
    stateOf(props) === "draft",
    told && content !== undefined,
    task.kind === "if" &&
      (rule !== undefined || settings?.condition !== undefined),
    task.kind === "decide" && settings?.question !== undefined,
    task.kind === "forEach" && detail?.over !== undefined,
    said !== undefined && said !== "",
    task.kind === "agent" &&
      (detail?.uses !== undefined || agent !== undefined),
  ].some(Boolean);
};

/**
 * What a card holds under its head, in its treatment, and a condition's
 * ways: Item's footers, handed to it as they are (Item wraps its row for
 * a footer it holds), so a call, not a component.
 */
const footOf = (
  props: FlowCardProps & {
    reason: string | undefined;
    shown: boolean;
    thinks: boolean;
  }
): ReactNode[] => {
  const {
    task,
    compact,
    ways,
    treatment = "panel",
    reason,
    shown,
    thinks,
  } = props;
  const summary =
    treatment === "quiet" && !compact ? summaryOf(props) : undefined;
  return [
    summary === undefined ? null : (
      <ItemFooter key="summary">
        <span
          {...stylex.props(
            styles.holds,
            styles.muted,
            styles.line,
            styles.under
          )}
        >
          {summary}
        </span>
      </ItemFooter>
    ),
    shown && holdsSomething(props, reason) ? (
      <ItemFooter key="holds">
        <span
          {...stylex.props(
            styles.holds,
            treatment === "panel" && styles.panel,
            treatment === "panel" && thinks && styles.panelThinks
          )}
        >
          <Holds {...props} reason={reason} />
        </span>
      </ItemFooter>
    ) : null,
    task.kind === "if" && !compact && ways.length > 1 ? (
      <ItemFooter key="ways">
        <Ways look={props.waysLook ?? "full"} ways={ways} />
      </ItemFooter>
    ) : null,
  ];
};

/** A card waiting for its data: Damsko's placeholders, each part its own size. */
const LoadingCard = ({ id, compact }: { id: string; compact: boolean }) => (
  <span
    data-node={id}
    data-state="loading"
    {...stylex.props(styles.card, styles.frame)}
  >
    <Item loading style={fill.it}>
      <ItemMedia align="center" variant="icon" />
      <ItemContent>
        <ItemTitle />
        <ItemDescription />
      </ItemContent>
      {compact ? null : (
        <ItemFooter>
          <Skeleton style={styles.skeleton} variant="rectangular" />
        </ItemFooter>
      )}
    </Item>
  </span>
);

export const FlowCard = (props: FlowCardProps) => {
  const { i18n } = useLingui();
  const statusOf = useStatus();
  const subtitleOf = useSubtitle();
  const reasonOf = useReason();
  const { task, onSelect, compact, detail, treatment = "panel" } = props;
  const kind = kindOf(task);
  const state = stateOf(props);
  const status = statusOf(props, state);
  const reason = reasonOf(props, state);
  if (state === "loading") {
    return <LoadingCard compact={compact} id={task.id} />;
  }
  const thinks = task.kind === "agent" || task.kind === "generate";
  // A wait is only its head: a short card, known by its shortness.
  const waits = task.kind === "wait" || task.kind === "waitForEvent";
  const washed = treatment === "tinted" || task.kind === "agent";
  const who = whoOf(props);
  const shown = !(compact || waits || treatment === "quiet");
  const subtitle = subtitleOf(props);
  const pressable = state !== "readonly";
  return (
    <span
      data-node={task.id}
      data-state={state}
      {...stylex.props(...frameOf(task.kind, state, washed))}
    >
      <Item
        onClick={
          pressable
            ? () => {
                onSelect(task);
              }
            : undefined
        }
        style={fill.it}
        variant={washed || state === "draft" ? "default" : "outline"}
      >
        <ItemMedia align="center">
          <CardTile
            app={detail?.app?.name}
            icon={kind.icon}
            thinks={thinks}
            who={who}
          />
        </ItemMedia>
        <ItemContent>
          {/* Its name is the card's press (Damsko's ItemTitle carries it). */}
          <ItemTitle>
            <span {...stylex.props(styles.title)}>
              {task.label ?? i18n._(kind.word)}
            </span>
          </ItemTitle>
          <ItemDescription>
            <span data-part="quiet" {...stylex.props(styles.row)}>
              <Text color="muted" size="sm" truncate>
                {subtitle}
              </Text>
              {status === undefined ? null : (
                <span {...stylex.props(styles.keep)}>
                  <Pill loading={status.turning} tone={status.tone}>
                    {status.word}
                  </Pill>
                </span>
              )}
            </span>
          </ItemDescription>
        </ItemContent>
        {footOf({ ...props, reason, shown, thinks })}
      </Item>
    </span>
  );
};

/** Where the workflow starts: the pane of light in its tile, what came in last under it. */
export const StartCard = ({
  title,
  kind,
  content,
  compact,
  treatment = "panel",
}: {
  title: ReactNode;
  kind: string;
  content: StepContent | undefined;
  compact: boolean;
  treatment?: CardTreatment;
}) => {
  const message = content?.kind === "message" ? content : undefined;
  const shown = !(compact || message === undefined || treatment === "quiet");
  return (
    <span
      data-node="start"
      {...stylex.props(
        styles.card,
        styles.toneMint,
        treatment === "tinted" && styles.wash
      )}
    >
      <Item
        style={fill.it}
        variant={treatment === "tinted" ? "default" : "outline"}
      >
        <ItemMedia align="center">
          <IconTile icon={ZapIcon} variant="gradient" />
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
        {treatment === "quiet" && !compact && message !== undefined ? (
          <ItemFooter>
            <span
              {...stylex.props(
                styles.holds,
                styles.muted,
                styles.line,
                styles.under
              )}
            >
              {wordsOf(message.subject)}
            </span>
          </ItemFooter>
        ) : null}
        {shown && message !== undefined ? (
          <ItemFooter>
            <span
              {...stylex.props(
                styles.holds,
                treatment === "panel" && styles.panel
              )}
            >
              <Content content={message} />
            </span>
          </ItemFooter>
        ) : null}
      </Item>
    </span>
  );
};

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
