import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Meter } from "@grasp-os/ui/components/progress";
import {
  FileIcon,
  Icon,
  ListIcon,
  PlayIcon,
  SlidersHorizontalIcon,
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
import type { ReactNode } from "react";

import { HubSpotLogo, MistralLogo } from "../../connections/brand-logos.ts";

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
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    boxShadow: shadow.md,
  },
  // Referentie: the AI step's quiet lavender light; the agent's blue.
  ai: {
    backgroundImage: `linear-gradient(170deg, color-mix(in oklab, ${colors.lavender} 10%, ${colors.card}) 0%, ${colors.card} 55%)`,
    boxShadow: `${shadow.md}, inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.lavender} 16%, transparent)`,
  },
  agent: {
    backgroundImage: `linear-gradient(170deg, color-mix(in oklab, ${colors.info} 13%, ${colors.card}) 0%, ${colors.card} 60%)`,
    boxShadow: `${shadow.md}, inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.info} 20%, transparent)`,
  },
  // Inkt: deep ink with real depth: a light along its top inside, a soft mint halo round it.
  ink: {
    color: colors.brandPaper,
    backgroundColor: colors.brandInk,
    backgroundImage: `radial-gradient(90% 55% at 0% 0%, color-mix(in oklab, ${colors.brandMint} 20%, transparent), transparent 72%)`,
    boxShadow: `inset 0 ${size.hairline} 0 color-mix(in oklab, ${colors.brandPaper} 16%, transparent), 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 26%, transparent), 0 ${space["3"]} ${space["10"]} calc(-1 * ${space["2"]}) color-mix(in oklab, ${colors.brandMint} 30%, transparent), ${shadow.lg}`,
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
  // The face: a pane of Grasp's light, its bright core high on the left.
  face: {
    position: "relative",
    flexShrink: 0,
    width: size.avatarLg,
    height: size.avatarLg,
    overflow: "hidden",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.successFill,
    backgroundImage: colors.successLight,
    boxShadow: shadow.bevelSuccess,
  },
  faceAgent: {
    backgroundColor: colors.info,
    backgroundImage: `linear-gradient(180deg, color-mix(in oklab, ${colors.info} 82%, white), ${colors.info})`,
    boxShadow: `inset 0 ${size.hairline} 0 color-mix(in oklab, white 40%, transparent), 0 ${size.hairline} ${space["2"]} color-mix(in oklab, ${colors.info} 35%, transparent)`,
  },
  faceInk: {
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 45%, transparent), inset 0 ${size.hairline} 0 color-mix(in oklab, white 35%, transparent), 0 0 ${space["5"]} color-mix(in oklab, ${colors.brandMint} 40%, transparent)`,
  },
  // The light's core, high on the inner edge, so the face reads as a pane lit from one side.
  core: {
    position: "absolute",
    insetBlockStart: "-30%",
    insetInlineStart: "-25%",
    width: "95%",
    height: "95%",
    backgroundImage: colors.switchLight,
    mixBlendMode: "screen",
  },
  coreAgent: {
    backgroundImage: `radial-gradient(closest-side, white 0%, color-mix(in oklab, white 50%, transparent) 35%, transparent 70%)`,
    opacity: 0.75,
  },
  coreRunning: {
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: "2.4s",
    animationIterationCount: "infinite",
    animationTimingFunction: duration.easeInOut,
  },
  // The provider's own mark as the face (Resultaat): a white tile.
  tile: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.avatarLg,
    height: size.avatarLg,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    color: colors.foreground,
  },
  tileInk: {
    color: colors.brandInk,
    boxShadow: `0 0 ${space["5"]} color-mix(in oklab, ${colors.brandMint} 35%, transparent)`,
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
    whiteSpace: "nowrap",
    borderInlineStartWidth: { default: 0, ":not(:first-child)": size.hairline },
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  metaPartInk: {
    borderInlineStartColor: `color-mix(in oklab, ${colors.brandPaper} 14%, transparent)`,
  },
  // Field rows: the key, where it was read, the value right, its confidence under it.
  fields: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    columnGap: space["4"],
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
  fieldValue: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["1"],
  },
  value: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    textAlign: "end",
    whiteSpace: "nowrap",
  },
  meter: { width: space["16"] },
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
    gridTemplateColumns: `${space["20"]} minmax(0, 1fr)`,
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

/** The figures of a run in the page's language. */
const useFigures = () => {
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
    euros: (value: number) =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "EUR",
        maximumFractionDigits: 3,
      }).format(value),
    percent: (value: number) =>
      new Intl.NumberFormat(locale, { style: "percent" }).format(value),
  };
};

/** Who is speaking: the AI step or the agent. */
type Who = "ai" | "agent";

/** The face: Grasp's light, its core breathing while it runs. */
const Face = ({
  who,
  dark,
  running,
}: {
  who: Who;
  dark: boolean;
  running: boolean;
}) => (
  <span
    aria-hidden="true"
    {...stylex.props(
      styles.face,
      who === "agent" && !dark && styles.faceAgent,
      dark && styles.faceInk
    )}
  >
    <span
      {...stylex.props(
        styles.core,
        who === "agent" && !dark && styles.coreAgent,
        running && styles.coreRunning
      )}
    />
  </span>
);

/** The provider's own mark on a white tile: Resultaat's face. */
const ProviderTile = ({ dark }: { dark: boolean }) => (
  <span {...stylex.props(styles.tile, dark && styles.tileInk)}>
    <BrandIcon
      decorative
      logo={MistralLogo}
      name="Mistral"
      size="lg"
      tile={false}
    />
  </span>
);

/** How a step stands now. */
type State = "active" | "running" | "waiting";

/** The status under the name: a soft tinted pill. */
const Status = ({ state }: { state: State }) => {
  const { t } = useLingui();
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
      <Button size="xs" variant="ghost">
        <Icon icon={PlayIcon} />
        {t({ message: "Test", context: "run a workflow step once" })}
      </Button>
      <Button size="xs" variant="secondary">
        <Icon icon={SlidersHorizontalIcon} />
        {t({ message: "Set up", context: "open a workflow step's settings" })}
      </Button>
    </div>
  );
};

/** The head: face, name, status, and the actions on hover. */
const Head = ({
  face,
  name,
  state,
  chosen,
}: {
  face: ReactNode;
  name: string;
  state: State;
  chosen: boolean;
}) => (
  <div {...stylex.props(styles.head)}>
    {face}
    <div {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.name)}>{name}</span>
      <Status state={state} />
    </div>
    <Actions shown={chosen} />
  </div>
);

/** One part of the meta row: an icon or a mark, and its words. */
interface MetaPart {
  id: string;
  icon?: IconData;
  logo?: { data: IconData; name: string };
  text: string;
}

/** The meta row: quiet icons and words with dots between, never chips. */
const Meta = ({ parts, dark }: { parts: MetaPart[]; dark: boolean }) => (
  <div {...stylex.props(styles.meta, dark && styles.faintInk)}>
    {parts.map((part) => (
      <span
        key={part.id}
        {...stylex.props(styles.metaPart, dark && styles.metaPartInk)}
      >
        {part.icon === undefined ? null : <Icon icon={part.icon} />}
        {part.text}
      </span>
    ))}
  </div>
);

/** The AI step's meta row: its model, its source, its fields. */
const useAiMeta = (): MetaPart[] => {
  const { t } = useLingui();
  return [
    {
      id: "model",
      logo: { data: MistralLogo, name: "Mistral" },
      text: "Mistral Small",
    },
    { id: "source", icon: FileIcon, text: t`1 source` },
    { id: "fields", icon: ListIcon, text: t`3 fields` },
  ];
};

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

/** The fields as aligned rows: key and source left, value and confidence right. */
const FieldRows = ({ dark }: { dark: boolean }) => {
  const { t } = useLingui();
  const figures = useFigures();
  const fields = useReadFields();
  return (
    <div {...stylex.props(styles.fields, dark && styles.fieldsInk)}>
      {fields.map((field) => [
        <span key={`${field.id}-key`} {...stylex.props(styles.fieldKey)}>
          <span {...stylex.props(styles.key, dark && styles.mutedInk)}>
            {field.key}
          </span>
          <span {...stylex.props(styles.source, dark && styles.faintInk)}>
            {field.where}
          </span>
        </span>,
        <span key={`${field.id}-value`} {...stylex.props(styles.fieldValue)}>
          <span {...stylex.props(styles.value)}>{field.value}</span>
          <Meter
            aria-label={t`How sure`}
            getAriaValueText={() => figures.sure(field.sure)}
            size="sm"
            style={styles.meter}
            value={field.sure * 100}
            variant={field.sure < 0.85 ? "warning" : "success"}
          />
        </span>,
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

/** Identiteit: the last run's figures in a hairline strip. */
const Strip = ({
  dark,
  cells,
}: {
  dark: boolean;
  cells: { id: string; figure: string; label: string }[];
}) => (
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

/** The card's ground: Referentie's light, or Inkt's ink. */
const groundOf = (who: Who, dark: boolean) => [
  styles.card,
  !dark && (who === "ai" ? styles.ai : styles.agent),
  dark && styles.ink,
];

/** The AI step in one of the four variants. */
export const AiStepCard = ({
  variant,
  dark,
  running = false,
  chosen = false,
}: {
  variant: AiVariant;
  dark: boolean;
  /** The step runs now: its light breathes. */
  running?: boolean;
  /** Chosen on the canvas: its actions show. */
  chosen?: boolean;
}) => {
  const { t } = useLingui();
  const figures = useFigures();
  const meta = useAiMeta();
  const [lit, setLit] = useState("total");
  const face =
    variant === "resultaat" ? (
      <ProviderTile dark={dark} />
    ) : (
      <Face dark={dark} running={running} who="ai" />
    );
  return (
    <article data-step="ai" {...stylex.props(...groundOf("ai", dark))}>
      {variant === "lichtveld" ? <Band running={running} /> : null}
      <Head
        chosen={chosen}
        face={face}
        name={t`Invoice reader`}
        state={running ? "running" : "active"}
      />
      <span {...stylex.props(styles.purpose, dark && styles.mutedInk)}>
        {t`Reads the invoice and pulls out the supplier, amounts and VAT.`}
      </span>
      <Meta dark={dark} parts={meta} />
      {variant === "resultaat" || variant === "lichtveld" ? (
        <>
          <FieldRows dark={dark} />
          <RunFoot dark={dark} />
        </>
      ) : null}
      {variant === "bron" ? (
        <SourcePair dark={dark} lit={lit} onLight={setLit} />
      ) : null}
      {variant === "identiteit" ? (
        <Strip
          cells={[
            { id: "sure", figure: figures.sure(0.94), label: t`Sure` },
            { id: "time", figure: figures.seconds(1.2), label: t`Time` },
            { id: "cost", figure: figures.euros(0.002), label: t`Cost` },
          ]}
          dark={dark}
        />
      ) : null}
    </article>
  );
};

/** The agent, on the same anatomy: its face, its status, what it does, what it chose. */
export const AgentCard = ({
  dark,
  chosen = false,
}: {
  dark: boolean;
  chosen?: boolean;
}) => {
  const { t } = useLingui();
  const figures = useFigures();
  return (
    <article data-step="agent" {...stylex.props(...groundOf("agent", dark))}>
      <Head
        chosen={chosen}
        face={<Face dark={dark} running={false} who="agent" />}
        name={t`Support triage`}
        state="waiting"
      />
      <span {...stylex.props(styles.purpose, dark && styles.mutedInk)}>
        {t`Sorts each email and says what the customer needs.`}
      </span>
      <Meta
        dark={dark}
        parts={[
          {
            id: "model",
            logo: { data: MistralLogo, name: "Mistral" },
            text: "Mistral Large",
          },
          {
            id: "tools",
            logo: { data: HubSpotLogo, name: "HubSpot" },
            text: "HubSpot",
          },
          { id: "count", icon: WrenchIcon, text: t`3 tools` },
        ]}
      />
      <Strip
        cells={[
          { id: "chose", figure: t`Question`, label: t`Chose` },
          { id: "sure", figure: figures.percent(0.88), label: t`Sure` },
          { id: "options", figure: "3", label: t`Options` },
        ]}
        dark={dark}
      />
    </article>
  );
};
