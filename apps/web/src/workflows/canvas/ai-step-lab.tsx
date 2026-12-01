import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Meter } from "@grasp-os/ui/components/progress";
import {
  FileIcon,
  Icon,
  ListIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Orb } from "./orbs.tsx";
import type { OrbId } from "./orbs.tsx";

// The AI step and the agent, rethought (`/workflows/card-lab?r=3&ai=…`,
// concept/workflow-canvas only). Four ways to draw a model call on the
// canvas, all on one anatomy taken from a good agent card: a face that is
// light, not a sparkle; the name; a soft status under it; one plain line of
// what it does; a quiet meta row (model · sources · fields) with the
// provider's mark small in it; then what the last run gave.
//
//   resultaat   the provider's mark as the face; the fields as aligned rows,
//               each with its confidence as a thin Meter and where it was read
//   lichtveld   Damsko's working light as a thin band along the top edge,
//               breathing only while it runs; the same rows
//   bron        the invoice itself, small, beside the fields read from it,
//               each spot lit when its field is
//   identiteit  the anatomy alone: three figures of the last run in a
//               hairline strip, the actions only on hover or when chosen
//
// At most four text styles a card: the name, the body, a figure, the small
// muted line. Figures are tabular and stand right.

/** The four AI step variants. */
export type AiVariant = "resultaat" | "lichtveld" | "bron" | "identiteit";

/** Every variant, in the board's order. */
export const aiVariants: readonly AiVariant[] = [
  "resultaat",
  "lichtveld",
  "bron",
  "identiteit",
];

/** Whether `value` names a variant. */
export const isAiVariant = (value: unknown): value is AiVariant =>
  aiVariants.some((each) => each === value);

const breathe = stylex.keyframes({
  "0%": { opacity: 0.45 },
  "50%": { opacity: 1 },
  "100%": { opacity: 0.45 },
});

const at = stylex.create({
  rule: (width: number) => ({ width: `${String(width)}%` }),
  spot: (top: number, left: number, width: number) => ({
    position: "absolute",
    top: `${String(top)}%`,
    left: `${String(left)}%`,
    width: `${String(width)}%`,
    height: "8%",
    borderRadius: "2px",
    backgroundColor: "color-mix(in oklab, black 6%, transparent)",
  }),
});

const styles = stylex.create({
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    padding: space["5"],
    overflow: "hidden",
    color: colors.foreground,
    backgroundColor: colors.card,
    // Concentric: the tile, the strip and the panels inside (lg) stand the padding in.
    borderRadius: `calc(${radius.lg} + ${space["5"]})`,
    cornerShape: radius.shape,
    boxShadow: shadow.md,
  },
  // Referentie: white, raised, a hairline of the mint round it; the orb's light in its corner.
  light: {
    boxShadow: `${shadow.md}, inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 16%, transparent)`,
  },
  // Inkt: deep ink with real depth: a light along its top inside, a soft mint halo round it.
  ink: {
    color: colors.brandPaper,
    backgroundColor: colors.brandInk,
    backgroundImage: `radial-gradient(90% 55% at 0% 0%, color-mix(in oklab, ${colors.brandMint} 20%, transparent), transparent 72%)`,
    boxShadow: `inset 0 ${size.hairline} 0 color-mix(in oklab, ${colors.brandPaper} 16%, transparent), 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 26%, transparent), 0 ${space["3"]} ${space["10"]} calc(-1 * ${space["2"]}) color-mix(in oklab, ${colors.brandMint} 30%, transparent), ${shadow.lg}`,
  },
  // A very quiet light of the orb's own colour in the card's top corner.
  lightLime: {
    backgroundImage: `radial-gradient(70% 55% at 0% 0%, color-mix(in oklab, ${colors.brandLime} 26%, transparent), transparent 70%)`,
  },
  lightSea: {
    backgroundImage: `radial-gradient(70% 55% at 0% 0%, color-mix(in oklab, ${colors.brandSea} 24%, transparent), transparent 70%)`,
  },
  lightMint: {
    backgroundImage: `radial-gradient(70% 55% at 0% 0%, color-mix(in oklab, ${colors.brandMint} 14%, transparent), transparent 70%)`,
  },
  lightPine: {
    backgroundImage: `radial-gradient(70% 55% at 0% 0%, color-mix(in oklab, ${colors.brandPine} 10%, transparent), transparent 70%)`,
  },
  // ---- The head ----
  head: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
    minWidth: 0,
    flexGrow: 1,
  },
  name: {
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightSemibold,
    letterSpacing: font.trackingUiTitle,
  },
  // The actions: only on hover or when the card is chosen.
  actions: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineEnd: 0,
    display: "flex",
    gap: space["1"],
    opacity: {
      default: 0,
      ":is(article:hover *)": 1,
      ":is(article:focus-within *)": 1,
    },
    transitionProperty: "opacity",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  actionsShown: { opacity: 1 },
  // ---- Body ----
  purpose: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  mutedInk: {
    color: `color-mix(in oklab, ${colors.brandPaper} 72%, transparent)`,
  },
  faintInk: {
    color: `color-mix(in oklab, ${colors.brandPaper} 58%, transparent)`,
  },
  // The meta row: three equal columns across the card, each centred, a hairline between, on
  // the same grid as the strip of figures under it, so the two read as one system.
  meta: {
    display: "grid",
    gridAutoColumns: "minmax(0, 1fr)",
    gridAutoFlow: "column",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  metaPart: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["1"],
    minWidth: 0,
    paddingInline: space["2"],
    overflow: "hidden",
    whiteSpace: "nowrap",
    borderInlineStartWidth: { default: 0, ":not(:first-child)": size.hairline },
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  metaText: { overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 },
  metaIcon: { display: "inline-flex", flexShrink: 0 },
  metaPartInk: {
    borderInlineStartColor: `color-mix(in oklab, ${colors.brandPaper} 14%, transparent)`,
  },
  // Field rows: the key, where it was read, the value right, its confidence under it.
  fields: {
    display: "grid",
    // Key and source, the value standing right, its confidence in a column of its own: every
    // bar one width, level with its value.
    gridTemplateColumns: `minmax(0, 1fr) auto ${space["12"]}`,
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["3"],
    paddingBlockStart: space["4"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  fieldsInk: {
    borderBlockStartColor: `color-mix(in oklab, ${colors.brandPaper} 14%, transparent)`,
  },
  fieldKey: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  key: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  source: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    opacity: 0.8,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  value: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    textAlign: "end",
    whiteSpace: "nowrap",
  },
  meter: { alignSelf: "center" },
  // The name as the card's one press: stretched over the whole card.
  open: {
    appearance: "none",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightSemibold,
    letterSpacing: font.trackingUiTitle,
    textAlign: "start",
    cursor: "pointer",
    "::after": { content: '""', position: "absolute", inset: 0, zIndex: 0 },
    ":focus-visible": { outline: "none" },
  },
  // Running, on ink: the paper's mint, not the info blue, which clashes with the ink.
  runningInk: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    height: 18,
    paddingInline: space["2"],
    borderRadius: radius.full,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.brandMint,
    backgroundColor: `color-mix(in oklab, ${colors.brandMint} 16%, transparent)`,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 30%, transparent)`,
  },
  runningDot: {
    width: 6,
    height: 6,
    borderRadius: radius.full,
    backgroundColor: colors.brandMint,
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: "1.6s",
    animationIterationCount: "infinite",
    animationTimingFunction: duration.easeInOut,
  },
  foot: {
    display: "flex",
    justifyContent: "space-between",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  // The light along the top edge (Lichtveld): a thin band of Grasp's light, its glow falling in.
  band: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    height: space["8"],
    pointerEvents: "none",
  },
  bandLine: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    height: 2,
    backgroundImage: colors.promptInputLight,
    opacity: 0.9,
  },
  // Its glow, falling into the card under the line.
  bandGlow: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: space["4"],
    height: space["4"],
    backgroundImage: colors.promptInputLight,
    filter: `blur(${space["3"]})`,
    opacity: 0.4,
  },
  bandRunning: {
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: "2.4s",
    animationIterationCount: "infinite",
    animationTimingFunction: duration.easeInOut,
  },
  // Bron en uitkomst: the page, small, beside what was read from it.
  pair: {
    display: "grid",
    gridTemplateColumns: `${space["16"]} minmax(0, 1fr)`,
    gap: space["4"],
    alignItems: "start",
  },
  page: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    boxSizing: "border-box",
    aspectRatio: "1 / 1.35",
    padding: space["2"],
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    backgroundColor: "white",
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}, ${shadow.sm}`,
  },
  pageRule: {
    height: space["1"],
    borderRadius: radius.full,
    backgroundColor: "color-mix(in oklab, black 9%, transparent)",
  },
  pageHead: {
    width: "55%",
    height: space["2"],
    backgroundColor: "color-mix(in oklab, black 22%, transparent)",
  },
  spot: {
    transitionProperty: "background-color, box-shadow",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  spotLit: {
    backgroundColor: `color-mix(in oklab, ${colors.lavender} 55%, transparent)`,
    boxShadow: `0 0 0 ${size.hairline} color-mix(in oklab, ${colors.lavender} 70%, transparent)`,
  },
  read: {
    display: "flex",
    flexDirection: "column",
  },
  readRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlock: space["1"],
    paddingInline: space["2"],
    marginInline: `calc(-1 * ${space["2"]})`,
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    transitionProperty: "background-color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  readRowLit: {
    backgroundColor: `color-mix(in oklab, ${colors.lavender} 12%, transparent)`,
  },
  // Identiteit: the last run's figures in a hairline strip.
  strip: {
    display: "grid",
    gridAutoColumns: "minmax(0, 1fr)",
    gridAutoFlow: "column",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    backgroundColor: `color-mix(in oklab, ${colors.card} 70%, transparent)`,
  },
  stripInk: {
    backgroundColor: `color-mix(in oklab, ${colors.brandPaper} 5%, transparent)`,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandPaper} 14%, transparent)`,
  },
  cell: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 0,
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderInlineStartWidth: { default: 0, ":not(:first-child)": size.hairline },
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  cellInk: {
    borderInlineStartColor: `color-mix(in oklab, ${colors.brandPaper} 14%, transparent)`,
  },
  figure: {
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightSemibold,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  label: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
});

/** How a step stands now. */
export type State = "active" | "running" | "waiting";

/** One column of the meta row: an icon and its words. */
export interface MetaPart {
  id: string;
  icon: IconData;
  text: string;
}

/** One figure of the strip: the figure, and what it counts. */
export interface Cell {
  id: string;
  figure: string;
  label: string;
}

/** An AI step or an agent, as the board draws it. */
export interface AgentSpec {
  id: string;
  kind: "ai" | "agent";
  orb: OrbId;
  name: string;
  purpose: string;
  state: State;
  meta: MetaPart[];
  strip: Cell[];
}

/** The figures of a run in the page's language. */
export const useFigures = () => {
  const { i18n } = useLingui();
  const { locale } = i18n;
  return {
    sure: (value: number) =>
      new Intl.NumberFormat(locale, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value),
    seconds: (value: number) =>
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "second",
        unitDisplay: "narrow",
        maximumFractionDigits: 1,
      }).format(value),
    euros: (value: number, digits = 3) =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "EUR",
        maximumFractionDigits: digits,
      }).format(value),
    percent: (value: number) =>
      new Intl.NumberFormat(locale, { style: "percent" }).format(value),
    count: (value: number) => new Intl.NumberFormat(locale).format(value),
  };
};

/** The Factuurlezer: the board's AI step. */
export const useInvoiceReader = (): AgentSpec => {
  const { t } = useLingui();
  const figures = useFigures();
  return {
    id: "invoice-reader",
    kind: "ai",
    orb: "door",
    name: t`Invoice reader`,
    purpose: t`Reads the invoice and pulls out the supplier, amounts and VAT.`,
    state: "active",
    meta: [
      { id: "model", icon: SparklesIcon, text: "Mistral Small" },
      { id: "source", icon: FileIcon, text: t`1 source` },
      { id: "fields", icon: ListIcon, text: t`3 fields` },
    ],
    strip: [
      { id: "sure", figure: figures.sure(0.94), label: t`Sure` },
      { id: "time", figure: figures.seconds(1.2), label: t`Time` },
      { id: "cost", figure: figures.euros(0.002), label: t`Cost` },
    ],
  };
};

/** Ticket triage: the board's agent. */
export const useTicketTriage = (): AgentSpec => {
  const { t } = useLingui();
  const figures = useFigures();
  return {
    id: "ticket-triage",
    kind: "agent",
    orb: "glass",
    name: t`Ticket triage`,
    purpose: t`Sorts each email and says what the customer needs.`,
    state: "waiting",
    meta: [
      { id: "model", icon: SparklesIcon, text: "Sonnet 5.5" },
      { id: "sources", icon: FileIcon, text: t`2 sources` },
      { id: "tools", icon: WrenchIcon, text: t`3 tools` },
    ],
    strip: [
      { id: "chose", figure: t`Question`, label: t`Chose` },
      { id: "sure", figure: figures.percent(0.88), label: t`Sure` },
      { id: "options", figure: "3", label: t`Options` },
    ],
  };
};

/** The orb's light in the card's corner, by the stop it is brightest in. */
const lightOf: Record<OrbId, stylex.StyleXStyles> = {
  door: styles.lightLime,
  glass: styles.lightSea,
  bloom: styles.lightLime,
  approve: styles.lightMint,
  working: styles.lightMint,
  texture: styles.lightMint,
  silk: styles.lightPine,
  embers: styles.lightMint,
};

/** The status under the name: a soft tinted pill; running on ink in the ink's own mint. */
const Status = ({ state, dark }: { state: State; dark: boolean }) => {
  const { t } = useLingui();
  if (state === "running" && dark) {
    return (
      <span {...stylex.props(styles.runningInk)}>
        <span {...stylex.props(styles.runningDot)} />
        {t({ message: "Running", context: "a workflow step's status" })}
      </span>
    );
  }
  if (state === "running") {
    return (
      <Badge loading size="sm" variant="info">
        {t({ message: "Running", context: "a workflow step's status" })}
      </Badge>
    );
  }
  if (state === "waiting") {
    return (
      <Badge size="sm" variant="warning">
        {t({ message: "Waiting", context: "a workflow step's status" })}
      </Badge>
    );
  }
  return (
    <Badge size="sm" variant="success">
      {t({ message: "Active", context: "a workflow step's status" })}
    </Badge>
  );
};

/** Test and Set up: shown on hover or when the card is chosen, never at rest. */
const Actions = ({ shown }: { shown: boolean }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.actions, shown && styles.actionsShown)}>
      <Button size="sm" variant="ghost">
        <Icon icon={PlayIcon} />
        {t({ message: "Test", context: "run a workflow step once" })}
      </Button>
      <Button size="sm" variant="secondary">
        <Icon icon={SlidersHorizontalIcon} />
        {t({ message: "Set up", context: "open a workflow step's settings" })}
      </Button>
    </div>
  );
};

/** The head: the orb, the name (the card's press), the status, the actions on hover. */
const Head = ({
  spec,
  dark,
  running,
  chosen,
  onOpen,
}: {
  spec: AgentSpec;
  dark: boolean;
  running: boolean;
  chosen: boolean;
  onOpen: (() => void) | undefined;
}) => (
  <div {...stylex.props(styles.head)}>
    <Orb dark={dark} orb={spec.orb} running={running} />
    <div {...stylex.props(styles.words)}>
      {onOpen === undefined ? (
        <span {...stylex.props(styles.name)}>{spec.name}</span>
      ) : (
        <button onClick={onOpen} type="button" {...stylex.props(styles.open)}>
          {spec.name}
        </button>
      )}
      <Status dark={dark} state={running ? "running" : spec.state} />
    </div>
    <Actions shown={chosen} />
  </div>
);

/** The meta row: three equal columns, each its words alone, centred, a hairline between. */
const Meta = ({ parts, dark }: { parts: MetaPart[]; dark: boolean }) => (
  <div {...stylex.props(styles.meta, dark && styles.faintInk)}>
    {parts.map((part) => (
      <span
        key={part.id}
        {...stylex.props(styles.metaPart, dark && styles.metaPartInk)}
      >
        <span title={part.text} {...stylex.props(styles.metaText)}>
          {part.text}
        </span>
      </span>
    ))}
  </div>
);

/** What the AI step read: three fields, each with where it was read and how sure. */
const useReadFields = () => {
  const { t } = useLingui();
  return [
    {
      id: "supplier",
      key: t`Supplier`,
      value: "Drukkerij Delta",
      sure: 0.98,
      where: t`from factuur-0412.pdf · page 1`,
    },
    {
      id: "total",
      key: t`Total`,
      value: t`€2,480.50`,
      sure: 0.94,
      where: t`from factuur-0412.pdf · page 2`,
    },
    {
      id: "vat",
      key: t`VAT`,
      value: t`€430.50`,
      sure: 0.81,
      where: t`from factuur-0412.pdf · page 2`,
    },
  ];
};

/** The fields as aligned rows: key and source, the value, its confidence in a column of its own. */
const FieldRows = ({ dark }: { dark: boolean }) => {
  const { t } = useLingui();
  const figures = useFigures();
  return (
    <div {...stylex.props(styles.fields, dark && styles.fieldsInk)}>
      {useReadFields().map((field) => [
        <span key={`${field.id}-key`} {...stylex.props(styles.fieldKey)}>
          <span {...stylex.props(styles.key, dark && styles.mutedInk)}>
            {field.key}
          </span>
          <span {...stylex.props(styles.source, dark && styles.faintInk)}>
            {field.where}
          </span>
        </span>,
        <span key={`${field.id}-value`} {...stylex.props(styles.value)}>
          {field.value}
        </span>,
        <Meter
          aria-label={t`How sure`}
          getAriaValueText={() => figures.sure(field.sure)}
          key={`${field.id}-sure`}
          size="sm"
          style={styles.meter}
          value={field.sure * 100}
          variant={field.sure < 0.85 ? "warning" : "success"}
        />,
      ])}
    </div>
  );
};

/** The last run's time and cost, quiet, at the card's foot. */
const RunFoot = ({ dark }: { dark: boolean }) => {
  const { t } = useLingui();
  const figures = useFigures();
  return (
    <div {...stylex.props(styles.foot, dark && styles.faintInk)}>
      <span>{t`Last run`}</span>
      <span>{`${figures.seconds(1.2)} · ${figures.euros(0.002)}`}</span>
    </div>
  );
};

/** Lichtveld's light: a thin band along the top edge, its glow falling in; it breathes while it runs. */
const Band = ({ running }: { running: boolean }) => (
  <span aria-hidden="true" {...stylex.props(styles.band)}>
    <span {...stylex.props(styles.bandGlow, running && styles.bandRunning)} />
    <span {...stylex.props(styles.bandLine)} />
  </span>
);

/** The spots on the small page where each field was read: (top, left, width) in percent. */
const spots: Record<string, [number, number, number]> = {
  supplier: [8, 8, 46],
  total: [70, 52, 40],
  vat: [80, 52, 40],
};

/** Bron en uitkomst: the invoice, small, its spots lit as their fields are. */
const SourcePair = ({
  dark,
  lit,
  onLight,
}: {
  dark: boolean;
  lit: string;
  onLight: (id: string) => void;
}) => {
  const fields = useReadFields();
  return (
    <div {...stylex.props(styles.pair)}>
      <span aria-hidden="true" {...stylex.props(styles.page)}>
        <span {...stylex.props(styles.pageRule, styles.pageHead)} />
        {[62, 80, 48, 74, 66, 40, 70].map((width, index) => (
          <span
            // The page's rules are drawn once and never move.
            key={index}
            {...stylex.props(styles.pageRule, at.rule(width))}
          />
        ))}
        {fields.map((field) => {
          const [top, left, width] = spots[field.id] ?? [0, 0, 0];
          return (
            <span
              key={field.id}
              {...stylex.props(
                styles.spot,
                at.spot(top, left, width),
                lit === field.id && styles.spotLit
              )}
            />
          );
        })}
      </span>
      <div {...stylex.props(styles.read)}>
        {fields.map((field) => (
          <div
            key={field.id}
            onPointerEnter={() => {
              onLight(field.id);
            }}
            {...stylex.props(
              styles.readRow,
              lit === field.id && styles.readRowLit
            )}
          >
            <span {...stylex.props(styles.key, dark && styles.mutedInk)}>
              {field.key}
            </span>
            <span {...stylex.props(styles.value)}>{field.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

/** The last run's figures in a hairline strip, on the meta row's grid. */
const Strip = ({ dark, cells }: { dark: boolean; cells: Cell[] }) => (
  <div {...stylex.props(styles.strip, dark && styles.stripInk)}>
    {cells.map((cell) => (
      <span
        key={cell.id}
        {...stylex.props(styles.cell, dark && styles.cellInk)}
      >
        <span {...stylex.props(styles.figure)}>{cell.figure}</span>
        <span {...stylex.props(styles.label, dark && styles.faintInk)}>
          {cell.label}
        </span>
      </span>
    ))}
  </div>
);

/** A card's ground: Referentie's white with the orb's light, or Inkt's ink. */
const groundOf = (orb: OrbId, dark: boolean) => [
  styles.card,
  !dark && styles.light,
  !dark && lightOf[orb],
  dark && styles.ink,
];

/** The card's shared props. */
interface CardProps {
  dark: boolean;
  /** The step runs now: its orb's light drifts. */
  running?: boolean;
  /** Chosen on the canvas: its actions show. */
  chosen?: boolean;
  /** Its step's id on a canvas (`data-step`), so lines find it. */
  step?: string;
  /** A press on its name opens it in the editor. */
  onOpen?: () => void;
}

/** The AI step in one of the four variants. */
export const AiStepCard = ({
  variant,
  dark,
  running = false,
  chosen = false,
  step,
  onOpen,
  spec,
}: CardProps & { variant: AiVariant; spec?: AgentSpec }) => {
  const reader = useInvoiceReader();
  const drawn = spec ?? reader;
  const [lit, setLit] = useState("total");
  return (
    <article data-step={step} {...stylex.props(...groundOf(drawn.orb, dark))}>
      {variant === "lichtveld" ? <Band running={running} /> : null}
      <Head
        chosen={chosen}
        dark={dark}
        onOpen={onOpen}
        running={running}
        spec={drawn}
      />
      <span {...stylex.props(styles.purpose, dark && styles.mutedInk)}>
        {drawn.purpose}
      </span>
      <Meta dark={dark} parts={drawn.meta} />
      {variant === "resultaat" || variant === "lichtveld" ? (
        <FieldRows dark={dark} />
      ) : null}
      {variant === "bron" ? (
        <SourcePair dark={dark} lit={lit} onLight={setLit} />
      ) : null}
      {variant === "identiteit" ? (
        <Strip cells={drawn.strip} dark={dark} />
      ) : (
        <RunFoot dark={dark} />
      )}
    </article>
  );
};

/** An agent (or an AI step) on the identity anatomy: orb, name, status, purpose, meta, strip. */
export const AgentCard = ({
  dark,
  running = false,
  chosen = false,
  step,
  onOpen,
  spec,
}: CardProps & { spec?: AgentSpec }) => {
  const triage = useTicketTriage();
  const drawn = spec ?? triage;
  return (
    <article data-step={step} {...stylex.props(...groundOf(drawn.orb, dark))}>
      <Head
        chosen={chosen}
        dark={dark}
        onOpen={onOpen}
        running={running}
        spec={drawn}
      />
      <span {...stylex.props(styles.purpose, dark && styles.mutedInk)}>
        {drawn.purpose}
      </span>
      <Meta dark={dark} parts={drawn.meta} />
      <Strip cells={drawn.strip} dark={dark} />
    </article>
  );
};
