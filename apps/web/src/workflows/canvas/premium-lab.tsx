import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Heading } from "@grasp-os/ui/components/heading";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CheckIcon,
  CircleAlertIcon,
  Icon,
  MessageCircleIcon,
  TagIcon,
  SparklesIcon,
  SplitIcon,
  UserSparklesIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

import {
  GmailLogo,
  HubSpotLogo,
  ShopifyLogo,
} from "../../connections/brand-logos.ts";
import {
  ExactMark,
  MollieMark,
  OutlookMark,
  SendcloudMark,
} from "./concept-marks.ts";

// The premium card board (`/workflows/card-lab?r=3`, concept/workflow-canvas
// only): the same seven steps drawn four ways, each on a canvas with its
// lines, under the measured reference, to choose a base card before any
// more is built on it. Every value is a Damsko token where one exists;
// the few that are not are named in the board's notes as Damsko requests.
//
//   Referentie  the clean cards Ruben pointed to: large white cards, a
//               white logo tile, colour in the pills, a luminous blue agent.
//   Glas        Damsko's light: luminous washes and a light edge on the
//               thinking steps, frosted panels, glowing sockets.
//   Inkt        the thinking steps as deep ink cards with light words and a
//               glow, every other card bright white and well raised.
//   Stil        quiet luxury: no boxes inside, aligned key and value rows
//               with hairlines between, colour only on marks and dots.

/** The four directions. */
type Direction = "reference" | "glass" | "ink" | "still";

/** What a pill's colour says: a value, a count, a field, a rule's words. */
type Tone = "blue" | "purple" | "orange" | "grey" | "green";

const styles = stylex.create({
  board: {
    display: "flex",
    flexDirection: "column",
    gap: space["16"],
    boxSizing: "border-box",
    width: "100%",
    paddingInline: { default: space["4"], [media.md]: space["8"] },
    paddingBlockStart: space["8"],
    paddingBlockEnd: space["24"],
  },
  intro: { display: "flex", flexDirection: "column", gap: space["1"] },
  section: { display: "flex", flexDirection: "column", gap: space["4"] },
  // The reference as captured: at its own size, 1440 wide drawn at half its pixels.
  capture: {
    width: "100%",
    maxWidth: "60rem",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: size.borderStrong,
  },
  spec: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 22rem), 1fr))",
    gap: space["6"],
  },
  // The canvas: its dots, room round the cards.
  canvas: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "repeat(2, minmax(0, 23rem))",
    },
    justifyContent: "start",
    columnGap: space["24"],
    rowGap: space["12"],
    padding: { default: space["6"], [media.md]: space["12"] },
    overflow: "hidden",
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
  },
  inkCanvas: { backgroundColor: colors.background },
  // Glas: the canvas lit from two corners, so the frosted cards show the light through.
  glassCanvas: {
    backgroundImage: `radial-gradient(60% 50% at 20% 30%, color-mix(in oklab, ${colors.brandMint} 30%, transparent), transparent 70%), radial-gradient(50% 45% at 85% 75%, color-mix(in oklab, ${colors.brandSea} 28%, transparent), transparent 70%), radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `100% 100%, 100% 100%, ${size.texturePitch} ${size.texturePitch}`,
  },
  column: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    gap: space["12"],
  },
  lines: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
    zIndex: 0,
  },
  // ---- The card, every direction ----
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    color: colors.foreground,
    backgroundColor: colors.card,
    cornerShape: radius.shape,
  },
  // Referentie: a large white card, soft lift, generous room.
  refCard: {
    gap: space["4"],
    padding: space["5"],
    borderRadius: radius["2xl"],
    boxShadow: shadow.md,
  },
  // A luminous blue wash for the agent; a lighter one for an AI step.
  refAgent: {
    backgroundImage: `linear-gradient(165deg, color-mix(in oklab, ${colors.info} 16%, ${colors.card}) 0%, color-mix(in oklab, ${colors.info} 6%, ${colors.card}) 60%, ${colors.card} 100%)`,
    boxShadow: `${shadow.md}, inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.info} 22%, transparent)`,
  },
  // An AI step: the agent's light, quieter, in lavender: one model call, not a worker.
  refAi: {
    backgroundImage: `linear-gradient(165deg, color-mix(in oklab, ${colors.lavender} 13%, ${colors.card}) 0%, color-mix(in oklab, ${colors.lavender} 5%, ${colors.card}) 60%, ${colors.card} 100%)`,
    boxShadow: `${shadow.md}, inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.lavender} 18%, transparent)`,
  },
  // Glas: the light falls on it from above; its edge catches it.
  glassCard: {
    gap: space["4"],
    padding: space["5"],
    borderRadius: radius["2xl"],
    backgroundColor: `color-mix(in oklab, ${colors.card} 70%, transparent)`,
    backdropFilter: "blur(20px) saturate(1.4)",
    boxShadow: `${shadow.lg}, inset 0 ${size.hairline} 0 color-mix(in oklab, white 70%, transparent)`,
  },
  glassThinks: {
    backgroundImage: `radial-gradient(120% 80% at 15% 0%, color-mix(in oklab, ${colors.brandMint} 38%, transparent) 0%, transparent 60%), radial-gradient(90% 70% at 100% 100%, color-mix(in oklab, ${colors.brandSea} 30%, transparent) 0%, transparent 65%), linear-gradient(180deg, ${colors.card}, ${colors.card})`,
    boxShadow: `${shadow.lg}, 0 0 ${space["8"]} color-mix(in oklab, ${colors.mint} 22%, transparent), inset 0 ${size.hairline} 0 color-mix(in oklab, white 80%, transparent)`,
  },
  // Inkt: the thinking steps in deep ink, light words, a soft glow.
  inkCard: {
    gap: space["4"],
    padding: space["5"],
    borderRadius: radius["2xl"],
    boxShadow: shadow.lg,
  },
  inkThinks: {
    color: colors.brandPaper,
    backgroundColor: colors.brandInk,
    backgroundImage: `radial-gradient(100% 60% at 0% 0%, color-mix(in oklab, ${colors.brandMint} 22%, transparent), transparent 70%)`,
    boxShadow: `0 ${space["2"]} ${space["10"]} color-mix(in oklab, ${colors.brandPine} 35%, transparent), 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 30%, transparent)`,
  },
  // Stil: a flat white sheet with a hairline, the most room.
  stillCard: {
    gap: space["5"],
    padding: space["6"],
    borderRadius: radius.xl,
    boxShadow: size.borderStrong,
  },
  // ---- The head ----
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    minWidth: 0,
    flexGrow: 1,
  },
  title: {
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    overflow: "hidden",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
  },
  titleLarge: { fontSize: font.textLg, lineHeight: font.textLgLine },
  subtitle: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  onInk: {
    color: `color-mix(in oklab, ${colors.brandPaper} 64%, transparent)`,
  },
  // A white tile with a hairline and a soft lift, the mark in its colours.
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
    color: colors.mintDeep,
    [iconVars.size]: size.iconDefault,
  },
  // Referentie: an icon with a logo's weight, in its kind's hue.
  tileRef: {
    [iconVars.size]: `calc(${size.avatarLg} / 2)`,
    [iconVars.stroke]: `calc(${size.iconStroke} * 1.25)`,
  },
  toneCondition: { color: colors.warning },
  toneApproval: { color: colors.info },
  toneAi: { color: colors.lavender },
  toneAgent: { color: colors.info },
  tileInk: {
    backgroundColor: `color-mix(in oklab, ${colors.brandPaper} 10%, transparent)`,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandPaper} 18%, transparent)`,
    color: colors.brandMint,
  },
  tileStill: {
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: radius.md,
    boxShadow: size.borderStrong,
  },
  status: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
    alignSelf: "flex-start",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  dot: {
    width: space["2"],
    height: space["2"],
    borderRadius: radius.full,
    backgroundColor: colors.success,
  },
  // ---- What a card holds ----
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    padding: space["4"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  panelGlass: {
    // A plain round corner: the squircle leaves specks round a blurred panel.
    cornerShape: "round",
    backgroundColor: `color-mix(in oklab, ${colors.card} 62%, transparent)`,
    backdropFilter: "blur(12px) saturate(1.2)",
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, white 60%, transparent)`,
  },
  panelInk: {
    backgroundColor: `color-mix(in oklab, ${colors.brandPaper} 7%, transparent)`,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandPaper} 12%, transparent)`,
  },
  panelAgent: {
    backgroundColor: `color-mix(in oklab, ${colors.card} 60%, transparent)`,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.info} 16%, transparent)`,
  },
  // Stil: no box, rows with a hairline between.
  rows: {
    display: "flex",
    flexDirection: "column",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  row: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["4"],
    paddingBlock: space["2"],
    borderBlockStartWidth: { default: 0, ":not(:first-child)": size.hairline },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  key: { color: colors.mutedForeground, flexShrink: 0 },
  value: {
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    textAlign: "end",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  subject: { fontWeight: font.weightMedium },
  body: { color: colors.mutedForeground },
  bodyInk: {
    color: `color-mix(in oklab, ${colors.brandPaper} 70%, transparent)`,
  },
  pills: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  // A soft tint of its own colour, its words in the same hue: the key lighter, the value bolder.
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    height: size.chip,
    paddingInline: space["3"],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    whiteSpace: "nowrap",
  },
  pillRound: { borderRadius: radius.full },
  key2: { opacity: 0.75 },
  val2: { fontWeight: font.weightMedium, fontVariantNumeric: "tabular-nums" },
  blue: {
    color: colors.info,
    backgroundColor: `color-mix(in oklab, ${colors.info} 11%, transparent)`,
  },
  purple: {
    color: colors.lavender,
    backgroundColor: `color-mix(in oklab, ${colors.lavender} 11%, transparent)`,
  },
  orange: {
    color: colors.warning,
    backgroundColor: `color-mix(in oklab, ${colors.warning} 13%, transparent)`,
  },
  green: {
    color: colors.success,
    backgroundColor: `color-mix(in oklab, ${colors.success} 12%, transparent)`,
  },
  grey: {
    color: colors.foreground,
    backgroundColor: `color-mix(in oklab, ${colors.foreground} 6%, transparent)`,
  },
  mono: { fontFamily: font.mono },
  marks: { display: "flex", flexWrap: "wrap", gap: space["6"] },
  markCell: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
  },
  // On an ink card: the paper's light, a veil of it behind.
  pillInk: {
    color: `color-mix(in oklab, ${colors.brandPaper} 92%, transparent)`,
    backgroundColor: `color-mix(in oklab, ${colors.brandPaper} 11%, transparent)`,
  },
  // Rows that stand in their list as if this box were not there.
  contents: { display: "contents" },
  // An agent's choice: a darker row, then what else it weighed.
  choice: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklab, ${colors.info} 12%, transparent)`,
  },
  choiceInk: {
    backgroundColor: `color-mix(in oklab, ${colors.brandMint} 16%, transparent)`,
  },
  option: {
    display: "grid",
    gridTemplateColumns: `${size.iconSm} minmax(0, 1fr) auto`,
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
  },
  optionIcon: { display: "inline-flex", color: colors.mutedForeground },
  bar: {
    display: "block",
    gridColumn: "2 / 4",
    height: space["1"],
    borderRadius: radius.full,
    backgroundColor: `color-mix(in oklab, ${colors.foreground} 8%, transparent)`,
    overflow: "hidden",
  },
  barFill: {
    display: "block",
    height: "100%",
    borderRadius: radius.full,
    backgroundColor: colors.info,
  },
  barInk: { backgroundColor: colors.brandMint },
  number: { color: colors.mutedForeground, fontVariantNumeric: "tabular-nums" },
  grow: { flexGrow: 1, minWidth: 0 },
  // The end: a small pill on the line.
  end: {
    display: "inline-flex",
    alignSelf: "center",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  // ---- Lines ----
  line: { fill: "none", strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" },
  lineRef: { stroke: `color-mix(in oklab, ${colors.info} 45%, transparent)` },
  lineGlass: { stroke: colors.mint, strokeWidth: 2 },
  lineInk: { stroke: colors.foreground, strokeOpacity: 0.4 },
  lineStill: { stroke: colors.borderStrongColor, strokeWidth: 1 },
  glow: {
    fill: "none",
    stroke: colors.mint,
    strokeOpacity: 0.25,
    strokeWidth: 8,
    strokeLinecap: "round",
  },
  socket: { strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" },
  socketRef: {
    fill: colors.card,
    stroke: `color-mix(in oklab, ${colors.info} 60%, transparent)`,
  },
  socketGlass: { fill: colors.brandMint, stroke: colors.mintDeep },
  socketInk: { fill: colors.card, stroke: colors.brandInk },
  socketStill: { fill: colors.card, stroke: colors.borderStrongColor },
  label: {
    position: "absolute",
    zIndex: 2,
    transform: "translate(-50%, -50%)",
  },
});

const at = stylex.create({
  width: (share: number) => ({ width: `${String(share * 100)}%` }),
  point: (x: number, y: number) => ({ left: x, top: y }),
  down: (by: number) => ({ marginBlockStart: by }),
});

/** Whether a pill stands on an ink card: then it takes the paper's light. */
const OnInk = createContext(false);

/** A pill: a key lighter and a value bolder in one hue. */
const Pill = ({
  tone,
  label,
  value,
  mono = false,
  round = false,
}: {
  tone: Tone;
  label?: string;
  value: string;
  mono?: boolean;
  round?: boolean;
}) => (
  <span
    {...stylex.props(
      styles.pill,
      use(OnInk) ? styles.pillInk : styles[tone],
      round && styles.pillRound,
      mono && styles.mono
    )}
  >
    {label === undefined ? null : (
      <span {...stylex.props(styles.key2)}>{label}</span>
    )}
    <span {...stylex.props(styles.val2)}>{value}</span>
  </span>
);

/** An agent's tool or model as a pill led by its mark; on an ink card, in the paper's light. */
const ToolPill = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span
    {...stylex.props(styles.pill, use(OnInk) ? styles.pillInk : styles[tone])}
  >
    {children}
  </span>
);

/** A card's mark: an app's own logo, a person's face or the kind's icon, on its tile. */
const Tile = ({
  look,
  logo,
  name,
  icon,
  person,
  dark,
  kind,
}: {
  look: Direction;
  logo?: IconData;
  name?: string;
  icon?: IconData;
  person?: string;
  dark: boolean;
  kind: Step["kind"];
}) => {
  const hue = {
    condition: styles.toneCondition,
    approval: styles.toneApproval,
    ai: styles.toneAi,
    agent: styles.toneAgent,
    trigger: null,
    action: null,
  }[kind];
  if (person !== undefined) {
    return (
      <Avatar decorative name={person} size={look === "still" ? "sm" : "lg"}>
        <AvatarFallback />
      </Avatar>
    );
  }
  return (
    <span
      {...stylex.props(
        styles.tile,
        look === "reference" && styles.tileRef,
        look === "reference" && !dark && hue,
        dark && styles.tileInk,
        look === "still" && styles.tileStill
      )}
    >
      {logo === undefined || name === undefined ? (
        <Icon icon={icon ?? SparklesIcon} />
      ) : (
        <BrandIcon
          decorative
          logo={logo}
          name={name}
          size={look === "still" ? "sm" : "lg"}
          tile={false}
        />
      )}
    </span>
  );
};

/** What a step is, for the board: its words and what it holds. */
interface Step {
  id: string;
  kind: "trigger" | "action" | "ai" | "agent" | "condition" | "approval";
  title: string;
  subtitle: string;
  logo?: IconData;
  app?: string;
  icon?: IconData;
  person?: string;
  status?: string;
}

/** A card's surface in a direction: its ground, its wash, its lift. */
const surfaceOf = (
  look: Direction,
  kind: Step["kind"],
  inkAgent: boolean,
  dark: boolean
) => {
  const thinks = kind === "agent" || kind === "ai";
  return [
    styles.card,
    look === "reference" && styles.refCard,
    look === "reference" && kind === "agent" && !inkAgent && styles.refAgent,
    look === "reference" && kind === "ai" && styles.refAi,
    look === "glass" && styles.glassCard,
    look === "glass" && thinks && styles.glassThinks,
    look === "ink" && styles.inkCard,
    dark && styles.inkThinks,
    look === "still" && styles.stillCard,
  ];
};

/** One card, in a direction. */
const Card = ({
  look,
  step,
  agentInk = false,
  children,
}: {
  look: Direction;
  step: Step;
  /** Referentie's switch: the agent as an ink card in the same flow. */
  agentInk?: boolean;
  children: ReactNode;
}) => {
  const thinks = step.kind === "agent" || step.kind === "ai";
  const inkAgent = agentInk && step.kind === "agent";
  const dark = (look === "ink" && thinks) || inkAgent;
  return (
    <article
      data-step={step.id}
      {...stylex.props(...surfaceOf(look, step.kind, inkAgent, dark))}
    >
      <div {...stylex.props(styles.head)}>
        <Tile
          dark={dark}
          icon={step.icon}
          kind={step.kind}
          logo={step.logo}
          look={look}
          name={step.app}
          person={step.person}
        />
        <div {...stylex.props(styles.words)}>
          <span
            {...stylex.props(
              styles.title,
              look !== "still" && styles.titleLarge
            )}
          >
            {step.title}
          </span>
          <span {...stylex.props(styles.subtitle, dark && styles.onInk)}>
            {step.subtitle}
          </span>
        </div>
        {step.status === undefined ? null : (
          <span {...stylex.props(styles.status, dark && styles.onInk)}>
            <span {...stylex.props(styles.dot)} />
            {step.status}
          </span>
        )}
      </div>
      <OnInk value={dark}>{children}</OnInk>
    </article>
  );
};

/** What a card holds, in a box (Referentie, Glas, Inkt) or as rows (Stil). */
const Holds = ({
  look,
  kind,
  ink = false,
  children,
}: {
  look: Direction;
  kind: Step["kind"];
  /** On an ink card in any direction. */
  ink?: boolean;
  children: ReactNode;
}) => {
  if (look === "still") {
    return <div {...stylex.props(styles.rows)}>{children}</div>;
  }
  const thinks = kind === "agent" || kind === "ai";
  return (
    <div
      {...stylex.props(
        styles.panel,
        look === "glass" && styles.panelGlass,
        ((look === "ink" && thinks) || ink) && styles.panelInk,
        look === "reference" && kind === "agent" && !ink && styles.panelAgent
      )}
    >
      {children}
    </div>
  );
};

/** A key and its value: a row with a hairline (Stil), else a coloured pill. */
const Fact = ({
  look,
  label,
  value,
  tone,
}: {
  look: Direction;
  label: string;
  value: string;
  tone: Tone;
}) =>
  look === "still" ? (
    <div {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.key)}>{label}</span>
      <span {...stylex.props(styles.value)}>{value}</span>
    </div>
  ) : (
    <Pill label={label} tone={tone} value={value} />
  );

/** A row of facts: pills that wrap, or rows. */
const Facts = ({ look, children }: { look: Direction; children: ReactNode }) =>
  look === "still" ? (
    <div {...stylex.props(styles.contents)}>{children}</div>
  ) : (
    <div {...stylex.props(styles.pills)}>{children}</div>
  );

/** An agent's options: each with its icon, its share as a thin bar, the number at the end. */
const Option = ({
  icon,
  name,
  share,
  dark,
}: {
  icon: IconData;
  name: string;
  share: number;
  dark: boolean;
}) => {
  const { i18n } = useLingui();
  const percent = new Intl.NumberFormat(i18n.locale, {
    style: "percent",
  }).format(share);
  return (
    <div {...stylex.props(styles.option)}>
      <span {...stylex.props(styles.optionIcon, dark && styles.onInk)}>
        <Icon icon={icon} />
      </span>
      <span>{name}</span>
      <span {...stylex.props(styles.number, dark && styles.onInk)}>
        {percent}
      </span>
      <span {...stylex.props(styles.bar)}>
        <span
          {...stylex.props(
            styles.barFill,
            dark && styles.barInk,
            at.width(share)
          )}
        />
      </span>
    </div>
  );
};

/** The seven steps' words, in the page's language. */
const useSteps = (look: Direction) => {
  const { t } = useLingui();
  const steps = {
    trigger: {
      id: "trigger",
      kind: "trigger",
      title: t`When an invoice arrives`,
      subtitle: t`Gmail · facturen@noordkade.nl`,
      logo: GmailLogo,
      app: "Gmail",
      status: t`Live`,
    },
    action: {
      id: "action",
      kind: "action",
      title: t`Read the order`,
      subtitle: t`Shopify · Action`,
      logo: ShopifyLogo,
      app: "Shopify",
    },
    ai: {
      id: "ai",
      kind: "ai",
      title: t`Pull out the supplier, amounts and VAT`,
      subtitle: t`AI · Mistral Small`,
      icon: SparklesIcon,
    },
    agent: {
      id: "agent",
      kind: "agent",
      title: t`Sort the email and say what they need`,
      subtitle: t`Agent · Mistral Large`,
      icon: UserSparklesIcon,
    },
    condition: {
      id: "condition",
      kind: "condition",
      title: t`The total is over €10,000`,
      subtitle: t`Condition · 2 ways`,
      icon: SplitIcon,
    },
    approval: {
      id: "approval",
      kind: "approval",
      title: t`Ask the CFO to approve`,
      subtitle: t`Approval · Sanne de Wit`,
      person: "Sanne de Wit",
    },
  } satisfies Record<string, Step>;
  if (look !== "reference") {
    return steps;
  }
  // Referentie: the invoice flow in the apps it runs on, an approval by a role.
  return {
    ...steps,
    trigger: {
      ...steps.trigger,
      subtitle: t`Outlook · facturen@noordkade.nl`,
      logo: OutlookMark,
      app: "Outlook",
    },
    action: {
      ...steps.action,
      title: t`Look the supplier up in Exact`,
      subtitle: t`Exact · Action`,
      logo: ExactMark,
      app: "Exact",
    },
    approval: {
      id: "approval",
      kind: "approval",
      title: t`Ask the CFO to approve`,
      subtitle: t`Approval · the CFO`,
      icon: UsersIcon,
    },
  } satisfies Record<string, Step>;
};

/** The seven cards of a direction, in two columns, with what each holds. */
const DirectionCards = ({
  look,
  agentInk,
  rightOffset,
}: {
  look: Direction;
  agentInk: boolean;
  /** How far the right column stands down, so the line between the columns is short. */
  rightOffset: number;
}) => {
  const { t } = useLingui();
  const steps = useSteps(look);
  const darkAgent = look === "ink" || agentInk;
  return (
    <>
      <div {...stylex.props(styles.column)}>
        <Card look={look} step={steps.trigger}>
          <Holds kind="trigger" look={look}>
            {look === "still" ? (
              <>
                <Fact
                  label={t`Subject`}
                  look={look}
                  tone="grey"
                  value={t`Invoice 2026-0412`}
                />
                <Fact
                  label={t`From`}
                  look={look}
                  tone="blue"
                  value="Drukkerij Delta"
                />
                <Fact
                  label={t`Attachment`}
                  look={look}
                  tone="grey"
                  value="factuur-0412.pdf"
                />
              </>
            ) : (
              <>
                <span
                  {...stylex.props(styles.subject)}
                >{t`Invoice 2026-0412`}</span>
                <span {...stylex.props(styles.body)}>
                  {t`Dear sir or madam, please find our invoice for the printing attached.`}
                </span>
                <Facts look={look}>
                  <Pill label={t`From`} tone="blue" value="Drukkerij Delta" />
                  <Pill tone="grey" value="factuur-0412.pdf" />
                </Facts>
              </>
            )}
          </Holds>
        </Card>
        <Card look={look} step={steps.action}>
          <Holds kind="action" look={look}>
            {look === "reference" ? (
              <Facts look={look}>
                <Pill label={t`Found`} tone="blue" value="Drukkerij Delta" />
                <Pill label={t`Supplier number`} tone="purple" value="20418" />
              </Facts>
            ) : (
              <Facts look={look}>
                <Fact label={t`Order`} look={look} tone="blue" value="#10482" />
                <Fact label={t`Items`} look={look} tone="purple" value="2" />
                <Fact
                  label={t`Amount`}
                  look={look}
                  tone="green"
                  value={t`€384.00`}
                />
              </Facts>
            )}
          </Holds>
        </Card>
        <Card look={look} step={steps.ai}>
          <Holds kind="ai" look={look}>
            <Facts look={look}>
              <Fact
                label={t`Supplier`}
                look={look}
                tone="blue"
                value="Drukkerij Delta"
              />
              <Fact
                label={t`Total`}
                look={look}
                tone="green"
                value={t`€2,480.50`}
              />
              <Fact
                label={t`VAT`}
                look={look}
                tone="purple"
                value={t`€430.50`}
              />
            </Facts>
          </Holds>
        </Card>
        <Card agentInk={agentInk} look={look} step={steps.agent}>
          <Holds ink={agentInk} kind="agent" look={look}>
            {look === "still" ? (
              <Fact
                label={t`Chose`}
                look={look}
                tone="blue"
                value={`${t`Question`} · 0,88`}
              />
            ) : (
              <div
                {...stylex.props(styles.choice, darkAgent && styles.choiceInk)}
              >
                <span {...stylex.props(styles.key2)}>{t`Chose`}</span>
                <span
                  {...stylex.props(styles.grow, styles.val2)}
                >{t`Question`}</span>
                <Pill round tone="blue" value="0,88" />
              </div>
            )}
            <Option
              dark={darkAgent}
              icon={MessageCircleIcon}
              name={t`Question`}
              share={0.88}
            />
            <Option
              dark={darkAgent}
              icon={CircleAlertIcon}
              name={t`Complaint`}
              share={0.09}
            />
            <Option
              dark={darkAgent}
              icon={TagIcon}
              name={t`Order`}
              share={0.03}
            />
          </Holds>
          {look === "still" ? null : (
            <Facts look={look}>
              <ToolPill tone="grey">
                <BrandIcon
                  decorative
                  logo={HubSpotLogo}
                  name="HubSpot"
                  size="xs"
                  tile={false}
                />
                HubSpot
              </ToolPill>
              <ToolPill tone="purple">
                <Icon icon={SparklesIcon} />
                Mistral Large
              </ToolPill>
            </Facts>
          )}
        </Card>
      </div>
      <div {...stylex.props(styles.column, at.down(rightOffset))}>
        <Card look={look} step={steps.condition}>
          <Holds kind="condition" look={look}>
            {look === "still" ? (
              <>
                <Fact
                  label={t({
                    message: "If",
                    context: "a condition's first rule",
                  })}
                  look={look}
                  tone="purple"
                  value={t`Total > €10,000`}
                />
                <Fact
                  label={t({
                    message: "And",
                    context: "a condition's next rule",
                  })}
                  look={look}
                  tone="orange"
                  value={t`Supplier is known`}
                />
              </>
            ) : (
              <>
                <Facts look={look}>
                  <Pill
                    tone="purple"
                    value={t({
                      message: "If",
                      context: "a condition's first rule",
                    })}
                  />
                  <Pill mono tone="grey" value="invoice.total" />
                  <Pill tone="grey" value=">" />
                  <Pill tone="blue" value={t`€10,000`} />
                </Facts>
                <Facts look={look}>
                  <Pill
                    tone="orange"
                    value={t({
                      message: "And",
                      context: "a condition's next rule",
                    })}
                  />
                  <Pill mono tone="grey" value="supplier.known" />
                  <Pill tone="blue" value={t`yes`} />
                </Facts>
              </>
            )}
          </Holds>
        </Card>
        <Card look={look} step={steps.approval}>
          <Holds kind="approval" look={look}>
            {look === "still" ? (
              <>
                <Fact
                  label={t`Asks`}
                  look={look}
                  tone="grey"
                  value={t`Do you approve this invoice?`}
                />
                <Fact
                  label={t`Waits`}
                  look={look}
                  tone="grey"
                  value={t`at most 3 days`}
                />
              </>
            ) : (
              <>
                <span>{t`Do you approve this invoice?`}</span>
                <Facts look={look}>
                  <Pill label={t`Amount`} tone="green" value={t`€12,480.00`} />
                  <Pill
                    label={t`Waits`}
                    tone="orange"
                    value={t`at most 3 days`}
                  />
                </Facts>
              </>
            )}
          </Holds>
        </Card>
        <span data-step="end" {...stylex.props(styles.end)}>
          <Icon icon={CheckIcon} />
          {t({ message: "Done", context: "where a workflow ends" })}
        </span>
      </div>
    </>
  );
};

/** The lines between the steps, measured from the cards as drawn. */
const useLines = (canvas: HTMLElement | null) => {
  const [lines, setLines] = useState<
    { d: string; a: [number, number]; b: [number, number] }[]
  >([]);
  useLayoutEffect(() => {
    if (canvas === null) {
      return () => {
        // Not drawn yet.
      };
    }
    const order = [
      "trigger",
      "action",
      "ai",
      "agent",
      "condition",
      "approval",
      "end",
    ];
    const read = () => {
      const frame = canvas.getBoundingClientRect();
      const box = (id: string) =>
        canvas.querySelector(`[data-step="${id}"]`)?.getBoundingClientRect();
      const next: { d: string; a: [number, number]; b: [number, number] }[] =
        [];
      for (const [index, id] of order.entries()) {
        const to = order[index + 1];
        const a = box(id);
        const b = to === undefined ? undefined : box(to);
        if (a === undefined || b === undefined) {
          continue;
        }
        // Into the next column: out of this card's side, into the next one's,
        // across the gap between the columns. Else down to the card under it.
        const beside = b.left >= a.right;
        const x1 = (beside ? a.right : a.left + a.width / 2) - frame.left;
        const y1 = (beside ? a.top + a.height / 2 : a.bottom) - frame.top;
        const x2 = (beside ? b.left : b.left + b.width / 2) - frame.left;
        const y2 = (beside ? b.top + b.height / 2 : b.top) - frame.top;
        const pull = beside
          ? Math.max(32, (x2 - x1) / 2)
          : Math.max(24, (y2 - y1) / 2);
        const d = beside
          ? `M ${String(x1)} ${String(y1)} C ${String(x1 + pull)} ${String(y1)} ${String(x2 - pull)} ${String(y2)} ${String(x2)} ${String(y2)}`
          : `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(y1 + pull)} ${String(x2)} ${String(y2 - pull)} ${String(x2)} ${String(y2)}`;
        next.push({ d, a: [x1, y1], b: [x2, y2] });
      }
      setLines(next);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
    };
  }, [canvas]);
  return lines;
};

/** How far the right column stands down: the condition's middle level with the agent's. */
const useStepDown = (canvas: HTMLElement | null, on: boolean): number => {
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    if (canvas === null || !on) {
      return () => {
        // Nothing to step down.
      };
    }
    const read = () => {
      const from = canvas
        .querySelector('[data-step="agent"]')
        ?.getBoundingClientRect();
      const to = canvas
        .querySelector('[data-step="condition"]')
        ?.getBoundingClientRect();
      if (from === undefined || to === undefined) {
        return;
      }
      const move = from.top + from.height / 2 - (to.top + to.height / 2);
      if (Math.abs(move) > 1) {
        setOffset((now) => Math.max(0, now + move));
      }
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
    };
  }, [canvas, on]);
  return offset;
};

/** A direction on its canvas: its cards, its lines, its sockets. */
const DirectionCanvas = ({
  look,
  agentInk = false,
}: {
  look: Direction;
  agentInk?: boolean;
}) => {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const lines = useLines(canvas);
  // Referentie: the right column stands down until its first card is level with the last of the
  // left, so the line between the columns is a short S across the gap, never the canvas's height.
  const rightOffset = useStepDown(canvas, look === "reference");
  const lineLook = {
    reference: styles.lineRef,
    glass: styles.lineGlass,
    ink: styles.lineInk,
    still: styles.lineStill,
  }[look];
  const socketLook = {
    reference: styles.socketRef,
    glass: styles.socketGlass,
    ink: styles.socketInk,
    still: styles.socketStill,
  }[look];
  return (
    <div
      ref={setCanvas}
      {...stylex.props(
        styles.canvas,
        look === "ink" && styles.inkCanvas,
        look === "glass" && styles.glassCanvas
      )}
    >
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        {lines.map((line) => (
          <g key={line.d}>
            {look === "glass" ? (
              <path d={line.d} {...stylex.props(styles.glow)} />
            ) : null}
            <path d={line.d} {...stylex.props(styles.line, lineLook)} />
            {[line.a, line.b].map(([x, y]) => (
              <circle
                cx={x}
                cy={y}
                key={`${String(x)}:${String(y)}`}
                r={look === "still" ? 3 : 4}
                {...stylex.props(styles.socket, socketLook)}
              />
            ))}
          </g>
        ))}
      </svg>
      <DirectionCards
        agentInk={agentInk}
        look={look}
        rightOffset={rightOffset}
      />
    </div>
  );
};

/** The apps' marks in Referentie's white tile: the brands' own, and stand-ins drawn for the concept. */
const Marks = () => {
  const { t } = useLingui();
  const marks = [
    { name: "Outlook", logo: OutlookMark, own: false },
    { name: "Exact", logo: ExactMark, own: false },
    { name: "Mollie", logo: MollieMark, own: false },
    { name: "Sendcloud", logo: SendcloudMark, own: false },
    { name: "Gmail", logo: GmailLogo, own: true },
    { name: "Shopify", logo: ShopifyLogo, own: true },
    { name: "HubSpot", logo: HubSpotLogo, own: true },
  ];
  return (
    <div {...stylex.props(styles.section)}>
      <Text color="muted" size="sm">
        {t`The marks in the tile. Outlook, Exact, Mollie and Sendcloud are simple stand-ins in their brand's colour until Damsko has their own marks.`}
      </Text>
      <div {...stylex.props(styles.marks)}>
        {marks.map((each) => (
          <span key={each.name} {...stylex.props(styles.markCell)}>
            <span {...stylex.props(styles.tile)}>
              <BrandIcon
                decorative
                logo={each.logo}
                name={each.name}
                size="lg"
                tile={false}
              />
            </span>
            <Text color={each.own ? "default" : "muted"} size="sm">
              {each.name}
            </Text>
          </span>
        ))}
      </div>
    </div>
  );
};

/** The measured reference: the capture, and what it measured. */
const Reference = () => {
  const { t } = useLingui();
  const items = [
    {
      id: "card",
      label: t`Card`,
      value: "245 × 99 px · radius 10 · padding 12 12 4 12",
    },
    {
      id: "edge",
      label: t`Edge and lift`,
      value: "0 0 0 0.5px 6% · 0 1px 1px −1px 10% · 0 1px 2px 5%",
    },
    { id: "title", label: t`Name`, value: "13 / 20 · 500 · #000" },
    {
      id: "subtitle",
      label: t`Line under it`,
      value: "12.5 / 18 · 400 · 61% black",
    },
    {
      id: "tag",
      label: t`Kind tag`,
      value: "10 / 16 · 500 · own hue on 8–10% of it · radius 5",
    },
    {
      id: "chip",
      label: t`Footer chip`,
      value: "12 / 18 · white, radius 7, the card's edge",
    },
    { id: "tile", label: t`Tile`, value: "22 px · radius 7 · 4% black" },
    {
      id: "line",
      label: t`Lines and sockets`,
      value: "1.9 px · 45% black · sockets 7 px, white, 22% ring",
    },
  ];
  return (
    <section id="measured" {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.intro)}>
        <Heading level={2} size="xs">
          {t`Reference: AffectUI's workflow builder, measured`}
        </Heading>
        <Text color="muted" size="sm">
          {t`At 100%, as the page draws it. Measured, its cards are small and dense: the premium look comes from the clean-card picture, which Reference follows.`}
        </Text>
      </div>
      <img
        alt={t`AffectUI's workflow builder at 100%`}
        src="/concept/affect-builder.png"
        {...stylex.props(styles.capture)}
      />
      <div {...stylex.props(styles.spec)}>
        <KeyValueList items={items} orientation="horizontal" />
      </div>
    </section>
  );
};

/** The premium card board. */
export const PremiumLab = () => {
  const { t } = useLingui();
  const [shown, setShown] = useState<string>("all");
  // Referentie's agent: the blue wash, or Inkt's ink card in the same flow.
  const [agent, setAgent] = useState<string>("light");
  const directions: { look: Direction; name: string; about: string }[] = [
    {
      look: "reference",
      name: t`1 · Reference`,
      about: t`Large white cards, a white logo tile, colour in the pills, a luminous blue agent.`,
    },
    {
      look: "glass",
      name: t`2 · Glass`,
      about: t`Damsko's light on the thinking steps, frosted panels, glowing lines and sockets.`,
    },
    {
      look: "ink",
      name: t`3 · Ink`,
      about: t`The thinking steps as deep ink cards with a soft glow; the rest bright white and raised.`,
    },
    {
      look: "still",
      name: t`4 · Still`,
      about: t`No boxes inside: aligned rows with hairlines, colour only on marks and dots.`,
    },
  ];
  return (
    <div {...stylex.props(styles.board)}>
      <div {...stylex.props(styles.intro)}>
        <Heading level={1} size="lg">
          {t`Premium cards`}
        </Heading>
        <Text color="muted">
          {t`The same seven steps four ways, at 100%, on a canvas with their lines, under the measured reference.`}
        </Text>
      </div>
      <ToggleGroup
        aria-label={t`Directions shown`}
        onValueChange={(next) => {
          const [value] = next;
          if (value !== undefined) {
            setShown(value);
          }
        }}
        size="sm"
        value={[shown]}
      >
        <ToggleGroupItem value="all">{t`All four`}</ToggleGroupItem>
        {directions.map((each) => (
          <ToggleGroupItem key={each.look} value={each.look}>
            {each.name}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Reference />
      {directions
        .filter((each) => shown === "all" || each.look === shown)
        .map((each) => (
          <section
            id={each.look}
            key={each.look}
            {...stylex.props(styles.section)}
          >
            <div {...stylex.props(styles.intro)}>
              <Heading level={2} size="xs">
                {each.name}
              </Heading>
              <Text color="muted" size="sm">
                {each.about}
              </Text>
            </div>
            {each.look === "reference" ? (
              <ToggleGroup
                aria-label={t`The agent's card`}
                onValueChange={(next) => {
                  const [value] = next;
                  if (value !== undefined) {
                    setAgent(value);
                  }
                }}
                size="sm"
                value={[agent]}
              >
                <ToggleGroupItem value="light">
                  {t({
                    message: "Agent: light",
                    context: "the agent card's look",
                  })}
                </ToggleGroupItem>
                <ToggleGroupItem value="ink">
                  {t({
                    message: "Agent: ink",
                    context: "the agent card's look",
                  })}
                </ToggleGroupItem>
              </ToggleGroup>
            ) : null}
            <DirectionCanvas
              agentInk={each.look === "reference" && agent === "ink"}
              look={each.look}
            />
            {each.look === "reference" ? <Marks /> : null}
          </section>
        ))}
    </div>
  );
};
