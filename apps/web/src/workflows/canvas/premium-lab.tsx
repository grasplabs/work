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
import { FamilyBoard, useFamily } from "./agent-family.tsx";
import { AgentCard, AiStepCard } from "./ai-step-lab.tsx";
import type { AiVariant } from "./ai-step-lab.tsx";
import { CanvasStage, toolbarVariants } from "./canvas-stage.tsx";
import type { Dock, ToolbarVariant } from "./canvas-stage.tsx";
import {
  ExactMark,
  MollieMark,
  OutlookMark,
  SendcloudMark,
} from "./concept-marks.ts";
import { Ends, flowOf, SnapDemo } from "./connectors.tsx";
import type { ConnectorStyle, End, Side, SnapPhase } from "./connectors.tsx";
import { StepEditor } from "./step-editor.tsx";
import { paletteVariants } from "./step-palettes.tsx";
import type { PaletteVariant } from "./step-palettes.tsx";

// The premium card board (`/workflows/card-lab?r=3`, concept/workflow-canvas
// only): the same seven steps drawn two ways, each on a canvas with its
// lines, under the measured reference. Every value is a Damsko token where
// one exists; the few that are not are named in the board's notes as Damsko
// requests. Glas and Stil were dropped (they stay in git history).
//
//   Referentie  the clean cards pointed to: large white cards, a white logo
//               tile, colour in the pills, a luminous blue agent.
//   Inkt        the thinking steps as deep ink cards with light words and a
//               glow, every other card bright white and well raised.
//
// `?ai=` draws the AI step and the agent anew (ai-step-lab.tsx); `?cn=`
// draws the connector as part of the card (connectors.tsx); `?snap=` opens
// the snapping demo in one of its phases.

/** The two directions. */
type Direction = "reference" | "ink";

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
    // Concentric: the tile and the panel inside (lg) stand the padding in, so the card's corner is lg + padding.
    borderRadius: `calc(${radius.lg} + ${space["5"]})`,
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
  // Inkt: the thinking steps in deep ink, light words, a soft glow.
  inkCard: {
    gap: space["4"],
    padding: space["5"],
    borderRadius: `calc(${radius.lg} + ${space["5"]})`,
    boxShadow: shadow.lg,
  },
  // Deep ink with real depth: a light along its top inside, a soft mint halo round it.
  inkThinks: {
    color: colors.brandPaper,
    backgroundColor: colors.brandInk,
    backgroundImage: `radial-gradient(90% 55% at 0% 0%, color-mix(in oklab, ${colors.brandMint} 20%, transparent), transparent 72%)`,
    boxShadow: `inset 0 ${size.hairline} 0 color-mix(in oklab, ${colors.brandPaper} 16%, transparent), 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 26%, transparent), 0 ${space["3"]} ${space["10"]} calc(-1 * ${space["2"]}) color-mix(in oklab, ${colors.brandMint} 30%, transparent), ${shadow.lg}`,
  },
  // ---- The head ----
  head: {
    display: "flex",
    // The tile stands at the top, the padding in from the corner on both edges, however long the title.
    alignItems: "flex-start",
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
  panelInk: {
    backgroundColor: `color-mix(in oklab, ${colors.brandPaper} 7%, transparent)`,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandPaper} 12%, transparent)`,
  },
  panelAgent: {
    backgroundColor: `color-mix(in oklab, ${colors.card} 60%, transparent)`,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.info} 16%, transparent)`,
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
  lineInk: { stroke: colors.foreground, strokeOpacity: 0.4 },
  socket: { strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" },
  socketRef: {
    fill: colors.card,
    stroke: `color-mix(in oklab, ${colors.info} 60%, transparent)`,
  },
  socketInk: { fill: colors.card, stroke: colors.brandInk },
  lineFlow: { stroke: "var(--flow)", strokeLinecap: "round" },
  variants: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 23rem), 1fr))",
    alignItems: "start",
    gap: space["8"],
    padding: { default: space["6"], [media.md]: space["10"] },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
  },
  variantsInk: { backgroundColor: colors.background },
  variant: { display: "flex", flexDirection: "column", gap: space["3"] },
  tools: { display: "flex", flexWrap: "wrap", gap: space["3"] },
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
      <Avatar decorative name={person} size="lg">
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
        dark && styles.tileInk
      )}
    >
      {logo === undefined || name === undefined ? (
        <Icon icon={icon ?? SparklesIcon} />
      ) : (
        <BrandIcon decorative logo={logo} name={name} size="lg" tile={false} />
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
) => [
  styles.card,
  look === "reference" && styles.refCard,
  look === "reference" && kind === "agent" && !inkAgent && styles.refAgent,
  look === "reference" && kind === "ai" && styles.refAi,
  look === "ink" && styles.inkCard,
  dark && styles.inkThinks,
];

/** Whether a step's card is ink in a direction. */
const darkOf = (look: Direction, kind: string, agentInk: boolean) =>
  (look === "ink" && (kind === "agent" || kind === "ai")) ||
  (agentInk && kind === "agent");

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
  const inkAgent = agentInk && step.kind === "agent";
  const dark = darkOf(look, step.kind, agentInk);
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
          <span {...stylex.props(styles.title, styles.titleLarge)}>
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

/** What a card holds, in a box. */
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
  const thinks = kind === "agent" || kind === "ai";
  return (
    <div
      {...stylex.props(
        styles.panel,
        ((look === "ink" && thinks) || ink) && styles.panelInk,
        look === "reference" && kind === "agent" && !ink && styles.panelAgent
      )}
    >
      {children}
    </div>
  );
};

/** A row of pills that wrap. */
const Facts = ({ children }: { children: ReactNode }) => (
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

/** The agent as first drawn: its choice, the options it weighed, its tools. */
const AgentAsDrawn = ({
  look,
  agentInk,
  step,
}: {
  look: Direction;
  agentInk: boolean;
  step: Step;
}) => {
  const { t } = useLingui();
  const darkAgent = look === "ink" || agentInk;
  return (
    <Card agentInk={agentInk} look={look} step={step}>
      <Holds ink={agentInk} kind="agent" look={look}>
        <div {...stylex.props(styles.choice, darkAgent && styles.choiceInk)}>
          <span {...stylex.props(styles.key2)}>{t`Chose`}</span>
          <span {...stylex.props(styles.grow, styles.val2)}>{t`Question`}</span>
          <Pill round tone="blue" value="0,88" />
        </div>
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
        <Option dark={darkAgent} icon={TagIcon} name={t`Order`} share={0.03} />
      </Holds>
      <Facts>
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
    </Card>
  );
};

/** The left column: the trigger, the lookup, the AI step and the agent. */
const LeftColumn = ({
  look,
  agentInk,
  ai,
  onOpen,
}: {
  look: Direction;
  agentInk: boolean;
  ai: AiVariant | undefined;
  onOpen: (id: string) => void;
}) => {
  const { t } = useLingui();
  const steps = useSteps(look);
  return (
    <div {...stylex.props(styles.column)}>
      <Card look={look} step={steps.trigger}>
        <Holds kind="trigger" look={look}>
          <span {...stylex.props(styles.subject)}>{t`Invoice 2026-0412`}</span>
          <span {...stylex.props(styles.body)}>
            {t`Dear sir or madam, please find our invoice for the printing attached.`}
          </span>
          <Facts>
            <Pill label={t`From`} tone="blue" value="Drukkerij Delta" />
            <Pill tone="grey" value="factuur-0412.pdf" />
          </Facts>
        </Holds>
      </Card>
      <Card look={look} step={steps.action}>
        <Holds kind="action" look={look}>
          {look === "reference" ? (
            <Facts>
              <Pill label={t`Found`} tone="blue" value="Drukkerij Delta" />
              <Pill label={t`Supplier number`} tone="purple" value="20418" />
            </Facts>
          ) : (
            <Facts>
              <Pill label={t`Order`} tone="blue" value="#10482" />
              <Pill label={t`Items`} tone="purple" value="2" />
              <Pill label={t`Amount`} tone="green" value={t`€384.00`} />
            </Facts>
          )}
        </Holds>
      </Card>
      {ai === undefined ? (
        <Card look={look} step={steps.ai}>
          <Holds kind="ai" look={look}>
            <Facts>
              <Pill label={t`Supplier`} tone="blue" value="Drukkerij Delta" />
              <Pill label={t`Total`} tone="green" value={t`€2,480.50`} />
              <Pill label={t`VAT`} tone="purple" value={t`€430.50`} />
            </Facts>
          </Holds>
        </Card>
      ) : (
        <AiStepCard
          dark={darkOf(look, "ai", agentInk)}
          onOpen={() => {
            onOpen("invoice-reader");
          }}
          step="ai"
          variant={ai}
        />
      )}
      {ai === undefined ? (
        <AgentAsDrawn agentInk={agentInk} look={look} step={steps.agent} />
      ) : (
        <AgentCard
          dark={darkOf(look, "agent", agentInk)}
          onOpen={() => {
            onOpen("ticket-triage");
          }}
          step="agent"
        />
      )}
    </div>
  );
};

/** The right column: the condition, the approval and the end. */
const RightColumn = ({
  look,
  rightOffset,
}: {
  look: Direction;
  rightOffset: number;
}) => {
  const { t } = useLingui();
  const steps = useSteps(look);
  return (
    <div {...stylex.props(styles.column, at.down(rightOffset))}>
      <Card look={look} step={steps.condition}>
        <Holds kind="condition" look={look}>
          <Facts>
            <Pill
              tone="purple"
              value={t({ message: "If", context: "a condition's first rule" })}
            />
            <Pill mono tone="grey" value="invoice.total" />
            <Pill tone="grey" value=">" />
            <Pill tone="blue" value={t`€10,000`} />
          </Facts>
          <Facts>
            <Pill
              tone="orange"
              value={t({ message: "And", context: "a condition's next rule" })}
            />
            <Pill mono tone="grey" value="supplier.known" />
            <Pill tone="blue" value={t`yes`} />
          </Facts>
        </Holds>
      </Card>
      <Card look={look} step={steps.approval}>
        <Holds kind="approval" look={look}>
          <span>{t`Do you approve this invoice?`}</span>
          <Facts>
            <Pill label={t`Amount`} tone="green" value={t`€12,480.00`} />
            <Pill label={t`Waits`} tone="orange" value={t`at most 3 days`} />
          </Facts>
        </Holds>
      </Card>
      <span data-step="end" {...stylex.props(styles.end)}>
        <Icon icon={CheckIcon} />
        {t({ message: "Done", context: "where a workflow ends" })}
      </span>
    </div>
  );
};

/** A line between two cards, and its two ends on their edges. */
interface Line {
  d: string;
  a: End;
  b: End;
}

/** The lines between the steps, measured from the cards as drawn. */
const useLines = (
  canvas: HTMLElement | null,
  look: Direction,
  agentInk: boolean
) => {
  const [lines, setLines] = useState<Line[]>([]);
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
      const next: Line[] = [];
      for (const [index, id] of order.entries()) {
        const to = order[index + 1];
        const a = box(id);
        const b = to === undefined ? undefined : box(to);
        if (a === undefined || b === undefined || to === undefined) {
          continue;
        }
        // Into the next column: out of this card's side, into the next one's,
        // across the gap between the columns. Else down to the card under it.
        const beside = b.left >= a.right;
        const x1 = (beside ? a.right : a.left + a.width / 2) - frame.left;
        const y1 = (beside ? a.top + a.height / 2 : a.bottom) - frame.top;
        const x2 = (beside ? b.left : b.left + b.width / 2) - frame.left;
        const y2 = (beside ? b.top + b.height / 2 : b.top) - frame.top;
        const fromSide: Side = beside ? "right" : "bottom";
        const toSide: Side = beside ? "left" : "top";
        // One source of truth: the line ends exactly where its ports stand.
        const [sx, sy, ex, ey] = [x1, y1, x2, y2];
        const pull = beside
          ? Math.max(32, (ex - sx) / 2)
          : Math.max(24, (ey - sy) / 2);
        const d = beside
          ? `M ${String(sx)} ${String(sy)} C ${String(sx + pull)} ${String(sy)} ${String(ex - pull)} ${String(ey)} ${String(ex)} ${String(ey)}`
          : `M ${String(sx)} ${String(sy)} C ${String(sx)} ${String(sy + pull)} ${String(ex)} ${String(ey - pull)} ${String(ex)} ${String(ey)}`;
        next.push({
          d,
          a: {
            id: `${id}:out`,
            x: x1,
            y: y1,
            side: fromSide,
            step: id,
            dark: darkOf(look, id, agentInk),
            joined: true,
          },
          b: {
            id: `${to}:in`,
            x: x2,
            y: y2,
            side: toSide,
            step: to,
            dark: darkOf(look, to, agentInk),
            joined: true,
          },
        });
      }
      // The same ends again change nothing, so the canvas never draws itself in a loop.
      setLines((now) =>
        JSON.stringify(now) === JSON.stringify(next) ? now : next
      );
    };
    read();
    // Every card, not only the canvas: a card that grows (a font arriving, a pill wrapping)
    // moves the ends below it while the canvas keeps its size.
    const observer = new ResizeObserver(read);
    observer.observe(canvas);
    for (const card of canvas.querySelectorAll("[data-step]")) {
      observer.observe(card);
    }
    // A card that moves without changing size (the right column stepping down) changes only
    // its column's style: read again then, but never for the ports' own changes, which follow.
    const moves = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            !(record.target instanceof Element) ||
            !record.target.closest("[data-port], svg")
        )
      ) {
        read();
      }
    });
    moves.observe(canvas, {
      attributes: true,
      attributeFilter: ["style", "class"],
      subtree: true,
    });
    const afterFonts = async () => {
      await document.fonts.ready;
      read();
    };
    void afterFonts();
    return () => {
      observer.disconnect();
      moves.disconnect();
    };
  }, [canvas, look, agentInk]);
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

/** The step under the pointer, so its card's ports answer the hover. */
const stepUnder = (target: EventTarget | null): string | null =>
  target instanceof Element
    ? (target.closest<HTMLElement>("[data-step]")?.dataset.step ?? null)
    : null;

/** A direction on its canvas: its cards, its lines, their ends. */
const DirectionCanvas = ({
  look,
  agentInk = false,
  ai,
  cn,
  onOpen,
}: {
  look: Direction;
  agentInk?: boolean;
  ai: AiVariant | undefined;
  cn: ConnectorStyle | undefined;
  onOpen: (id: string) => void;
}) => {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // The right column stands down until its first card is level with the last of the left, so the
  // line between the columns is a short S across the gap, never the canvas's height.
  const rightOffset = useStepDown(canvas, true);
  const lines = useLines(canvas, look, agentInk);
  const lineLook = look === "reference" ? styles.lineRef : styles.lineInk;
  const socketLook = look === "reference" ? styles.socketRef : styles.socketInk;
  return (
    <div
      onPointerLeave={() => {
        setHovered(null);
      }}
      onPointerOver={(event) => {
        setHovered(stepUnder(event.target));
      }}
      ref={setCanvas}
      {...stylex.props(
        styles.canvas,
        look === "ink" && styles.inkCanvas,
        flowOf(look)
      )}
    >
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        {lines.map((line) => (
          <g key={line.d}>
            <path
              d={line.d}
              {...stylex.props(
                styles.line,
                cn === undefined ? lineLook : styles.lineFlow
              )}
            />
            {cn === undefined
              ? [line.a, line.b].map((end) => (
                  <circle
                    cx={end.x}
                    cy={end.y}
                    key={end.id}
                    r={4}
                    {...stylex.props(styles.socket, socketLook)}
                  />
                ))
              : null}
          </g>
        ))}
      </svg>
      {cn === undefined ? null : (
        <Ends
          ends={lines.flatMap((line) => [line.a, line.b])}
          hovered={hovered}
          kind={cn}
        />
      )}
      <LeftColumn agentInk={agentInk} ai={ai} look={look} onOpen={onOpen} />
      <RightColumn look={look} rightOffset={rightOffset} />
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

/** The AI step's four variants side by side, at 100%, with the agent on the same anatomy. */
const AiBoard = ({
  look,
  onOpen,
}: {
  look: Direction;
  onOpen: (id: string) => void;
}) => {
  const open = () => {
    onOpen("invoice-reader");
  };
  const { t } = useLingui();
  const dark = look === "ink";
  const shown: {
    id: string;
    name: string;
    card: ReactNode;
  }[] = [
    {
      id: "resultaat",
      name: t`Result: the provider's mark, fields with how sure`,
      card: <AiStepCard dark={dark} onOpen={open} variant="resultaat" />,
    },
    {
      id: "lichtveld",
      name: t`Light field: at rest`,
      card: <AiStepCard dark={dark} onOpen={open} variant="lichtveld" />,
    },
    {
      id: "lichtveld-running",
      name: t`Light field: running, the light breathes`,
      card: (
        <AiStepCard dark={dark} onOpen={open} running variant="lichtveld" />
      ),
    },
    {
      id: "bron",
      name: t`Source and outcome: the invoice beside what was read`,
      card: <AiStepCard dark={dark} onOpen={open} variant="bron" />,
    },
    {
      id: "identiteit",
      name: t`Identity: the anatomy alone`,
      card: <AiStepCard dark={dark} onOpen={open} variant="identiteit" />,
    },
    {
      id: "identiteit-chosen",
      name: t`Identity: chosen, its actions shown`,
      card: (
        <AiStepCard chosen dark={dark} onOpen={open} variant="identiteit" />
      ),
    },
    {
      id: "agent",
      name: t`The agent on the same anatomy`,
      card: (
        <AgentCard
          dark={dark}
          onOpen={() => {
            onOpen("ticket-triage");
          }}
        />
      ),
    },
  ];
  return (
    <div
      data-ai-board={look}
      {...stylex.props(styles.variants, dark && styles.variantsInk)}
    >
      {shown.map((each) => (
        <div
          data-variant={each.id}
          key={each.id}
          {...stylex.props(styles.variant)}
        >
          <Text color="muted" size="sm">
            {each.name}
          </Text>
          {each.card}
        </div>
      ))}
    </div>
  );
};

/** #palette: the step palettes on a real stage, open, a drag from them onto a line opening it. */
const PaletteSection = ({ pal }: { pal: PaletteVariant | undefined }) => {
  const { t } = useLingui();
  const [shown, setShown] = useState<PaletteVariant>(pal ?? "lijst");
  const names: Record<PaletteVariant, string> = {
    lijst: t`a · List`,
    connectoren: t`b · Connectors first`,
    zoeken: t`c · Search first`,
    agents: t`d · Agents`,
    rail: t`e · Compact rail`,
  };
  return (
    <section id="palette" {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.intro)}>
        <Heading level={2} size="xs">
          {t`The steps to add`}
        </Heading>
        <Text color="muted" size="sm">
          {t`Only steps the platform has; what needs a change is marked as coming. Press one to add it, or drag it onto a line. + or / opens it.`}
        </Text>
      </div>
      <ToggleGroup
        aria-label={t`Palette shown`}
        onValueChange={(next) => {
          const value = paletteVariants.find((each) => each === next[0]);
          if (value !== undefined) {
            setShown(value);
          }
        }}
        size="sm"
        value={[shown]}
      >
        {paletteVariants.map((each) => (
          <ToggleGroupItem key={each} value={each}>
            {names[each]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <CanvasStage key={shown} openPalette palette={shown} toolbar="balk" />
    </section>
  );
};

/** #toolbar: the canvas's toolbar on a real stage at 100%, with the composer at its foot. */
const ToolbarSection = ({
  tb,
  st,
  dock,
  chat,
}: {
  tb: ToolbarVariant | undefined;
  st: "running" | "readonly" | undefined;
  dock: Dock | undefined;
  chat: boolean;
}) => {
  const { t } = useLingui();
  const [shown, setShown] = useState<ToolbarVariant>(tb ?? "balk");
  const [open, setOpen] = useState(chat);
  const [docked, setDocked] = useState<Dock>(dock ?? "a");
  const names: Record<ToolbarVariant, string> = {
    balk: t`a · Floating bar`,
    composer: t`b · In the composer`,
    hoeken: t`c · Corners`,
    rail: t`d · Vertical rail`,
    dock: t`e · Docked on the composer`,
  };
  return (
    <section id="toolbar" {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.intro)}>
        <Heading level={2} size="xs">
          {t`The canvas toolbar`}
        </Heading>
        <Text color="muted" size="sm">
          {t`Every control works: + opens the steps, V H C switch modes, fit and zoom change the drawing, Run plays a test run.`}
        </Text>
      </div>
      <ToggleGroup
        aria-label={t`Toolbar shown`}
        onValueChange={(next) => {
          const value = toolbarVariants.find((each) => each === next[0]);
          if (value !== undefined) {
            setShown(value);
          }
        }}
        size="sm"
        value={[shown]}
      >
        {toolbarVariants.map((each) => (
          <ToggleGroupItem key={each} value={each}>
            {names[each]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {shown === "dock" ? (
        <div {...stylex.props(styles.tools)}>
          <ToggleGroup
            aria-label={t`How it docks`}
            onValueChange={(next) => {
              if (next[0] === "a" || next[0] === "b") {
                setDocked(next[0]);
              }
            }}
            size="sm"
            value={[docked]}
          >
            <ToggleGroupItem value="a">{t`a · Shelf behind the composer`}</ToggleGroupItem>
            <ToggleGroupItem value="b">{t`b · Pill on its edge`}</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup
            aria-label={t`The chat`}
            onValueChange={(next) => {
              setOpen(next[0] === "open");
            }}
            size="sm"
            value={[open ? "open" : "closed"]}
          >
            <ToggleGroupItem value="closed">{t`Chat closed`}</ToggleGroupItem>
            <ToggleGroupItem value="open">{t`Chat open`}</ToggleGroupItem>
          </ToggleGroup>
        </div>
      ) : null}
      <CanvasStage
        chat={open}
        dock={docked}
        key={`${shown}-${st ?? "rest"}-${docked}`}
        onChat={setOpen}
        readOnly={st === "readonly"}
        running={st === "running"}
        toolbar={shown}
      />
    </section>
  );
};

/** The premium card board: Referentie and Inkt, their AI step, their connectors. */
export const PremiumLab = ({
  ai,
  cn,
  snap,
  ed,
  tb,
  st,
  pal,
  dock,
  chat,
}: {
  /** `?dock=`: how the docked toolbar sits on the composer. */
  dock?: Dock;
  /** `?chat=open`: the chat open beside the canvas. */
  chat?: "open";
  /** `?pal=`: the step palette shown at #palette. */
  pal?: PaletteVariant;
  /** `?tb=`: the canvas toolbar shown at #toolbar. */
  tb?: ToolbarVariant;
  /** `?st=`: the stage's state: a run under way, or a run looked at. */
  st?: "running" | "readonly";
  /** `?ed=`: the agent open in the editor, by its id. */
  ed?: string;
  /** `?ai=`: the AI step's variant on the canvases. */
  ai?: AiVariant;
  /** `?cn=`: how a line meets a card. */
  cn?: ConnectorStyle;
  /** `?snap=`: the phase the snapping demo opens in. */
  snap?: SnapPhase;
}) => {
  const { t } = useLingui();
  const [shown, setShown] = useState<string>("all");
  // Referentie's agent: the blue wash, or Inkt's ink card in the same flow.
  const [agent, setAgent] = useState<string>("light");
  const family = useFamily();
  const [editing, setEditing] = useState<string | undefined>(ed);
  const edited = family.find((each) => each.id === editing);
  const directions: { look: Direction; name: string; about: string }[] = [
    {
      look: "reference",
      name: t`1 · Reference`,
      about: t`Large white cards, a white logo tile, colour in the pills, a luminous blue agent.`,
    },
    {
      look: "ink",
      name: t`2 · Ink`,
      about: t`The thinking steps as deep ink cards with a soft glow; the rest bright white and raised.`,
    },
  ];
  return (
    <div {...stylex.props(styles.board)}>
      <div {...stylex.props(styles.intro)}>
        <Heading level={1} size="lg">
          {t`Premium cards`}
        </Heading>
        <Text color="muted">
          {t`The same seven steps two ways, at 100%, on a canvas with their lines, under the measured reference.`}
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
        <ToggleGroupItem value="all">{t`Both`}</ToggleGroupItem>
        {directions.map((each) => (
          <ToggleGroupItem key={each.look} value={each.look}>
            {each.name}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <PaletteSection pal={pal} />
      <ToolbarSection chat={chat === "open"} dock={dock} st={st} tb={tb} />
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
              ai={ai}
              cn={cn}
              look={each.look}
              onOpen={setEditing}
            />
            <div id={`${each.look}-ai`} {...stylex.props(styles.section)}>
              <Heading level={3} size="xs">
                {t`The AI step, four ways`}
              </Heading>
              <AiBoard look={each.look} onOpen={setEditing} />
            </div>
            <div id={`${each.look}-family`} {...stylex.props(styles.section)}>
              <Heading level={3} size="xs">
                {t`A family of agents, each known by its orb`}
              </Heading>
              <FamilyBoard
                dark={each.look === "ink"}
                onOpen={(spec) => {
                  setEditing(spec.id);
                }}
              />
            </div>
            <div id={`${each.look}-snap`} {...stylex.props(styles.section)}>
              <Heading level={3} size="xs">
                {t`Snapping a line`}
              </Heading>
              <SnapDemo ground={each.look} start={snap} kind={cn ?? "port"} />
            </div>
            {each.look === "reference" ? <Marks /> : null}
          </section>
        ))}
      {edited === undefined ? null : (
        <StepEditor
          key={edited.id}
          onClose={() => {
            setEditing(undefined);
          }}
          spec={edited}
        />
      )}
    </div>
  );
};
