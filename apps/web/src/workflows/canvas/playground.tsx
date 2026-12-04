import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CheckIcon,
  Icon,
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

import { GmailLogo, ShopifyLogo } from "../../connections/brand-logos.ts";
import { AgentBuilder } from "./agent-builder.tsx";
import { AgentCard } from "./agent-card.tsx";
import { FamilyBoard, useFamily } from "./agent-family.tsx";
import { AppMark, apps } from "./app-mark.tsx";
import type { App } from "./app-mark.tsx";
import { CommentStates, CommentsListStates } from "./canvas-comments.tsx";
import { CanvasStage } from "./canvas-stage.tsx";
import type { Dock } from "./canvas-stage.tsx";
import { flowVars } from "./canvas.stylex.ts";
import { Ends, flowOf, SnapDemo } from "./connectors.tsx";
import type { End, Side } from "./connectors.tsx";
import { StepEditor } from "./step-editor.tsx";

// The playground (`/workflows/playground`, concept/workflow-canvas only):
// only what was chosen, each part in a calm section of its own, to keep
// building on. The cards on a canvas in Referentie (white) and Inkt (ink)
// with the seated ports; the agent card; the family, one card in six orb
// colours; the agent builder; the steps panel; the toolbar docked on the
// composer; comments on the canvas; and drawing a line. A press on an
// agent's name opens the step editor. The earlier boards are in git history.

/** The two directions. */
type Direction = "reference" | "ink";

/** What a pill's colour says: a value, a count, a field, a rule's words. */
type Tone = "blue" | "purple" | "orange" | "grey" | "green";

// The lab's own layout: the reference capture at its size, and the columns its cards stand in.
// Damsko has no token for a capture's width or a lab column's.
const CAPTURE_WIDTH = "60rem";
const COLUMN_MIN = "22rem";
const COLUMN = "23rem";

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
    maxWidth: CAPTURE_WIDTH,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: size.borderStrong,
  },
  spec: {
    display: "grid",
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${COLUMN_MIN}), 1fr))`,
    gap: space["6"],
  },
  // The canvas: its dots, room round the cards.
  canvas: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: `repeat(2, minmax(0, ${COLUMN}))`,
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
    width: size.severityDot,
    height: size.severityDot,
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
  line: {
    fill: "none",
    strokeWidth: size.lineStrong,
    vectorEffect: "non-scaling-stroke",
  },
  lineRef: { stroke: `color-mix(in oklab, ${colors.info} 45%, transparent)` },
  lineInk: { stroke: colors.foreground, strokeOpacity: 0.4 },
  socket: { strokeWidth: size.lineStrong, vectorEffect: "non-scaling-stroke" },
  socketRef: {
    fill: colors.card,
    stroke: `color-mix(in oklab, ${colors.info} 60%, transparent)`,
  },
  socketInk: { fill: colors.card, stroke: colors.brandInk },
  lineFlow: { stroke: flowVars.flow, strokeLinecap: "round" },
  variants: {
    display: "grid",
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${COLUMN}), 1fr))`,
    alignItems: "start",
    gap: space["8"],
    padding: { default: space["6"], [media.md]: space["10"] },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
  },
  variantsInk: { backgroundColor: colors.background },
  variant: { display: "flex", flexDirection: "column", gap: space["3"] },
  nav: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["4"],
    rowGap: space["1"],
    paddingBlockStart: space["2"],
  },
  navLink: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    textDecoration: "none",
  },
  switches: { display: "flex", flexWrap: "wrap", gap: space["3"] },
  pairs: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["6"],
  },
  pair: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: `repeat(2, minmax(0, ${COLUMN}))`,
    },
    alignItems: "start",
    gap: space["6"],
    padding: space["8"],
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
  },
  pairInk: { backgroundColor: colors.background },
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

/** A card's mark: an app's own logo, a person's face or the kind's icon, on its tile. */
const Tile = ({
  look,
  app,
  icon,
  person,
  dark,
  kind,
}: {
  look: Direction;
  app?: App;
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
      {app === undefined ? (
        <Icon icon={icon ?? SparklesIcon} />
      ) : (
        <AppMark app={app} size="lg" />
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
  app?: App;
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
          app={step.app}
          look={look}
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

/** The seven steps' words, in the page's language. */
const useSteps = (look: Direction) => {
  const { t } = useLingui();
  const steps = {
    trigger: {
      id: "trigger",
      kind: "trigger",
      title: t`When an invoice arrives`,
      subtitle: t`Gmail · facturen@noordkade.nl`,
      app: { name: "Gmail", logo: GmailLogo },
      status: t`Live`,
    },
    action: {
      id: "action",
      kind: "action",
      title: t`Read the order`,
      subtitle: t`Shopify · Action`,
      app: { name: "Shopify", logo: ShopifyLogo },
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
      app: apps.outlook,
    },
    action: {
      ...steps.action,
      title: t`Look the supplier up in Exact`,
      subtitle: t`Exact · Action`,
      app: apps.exact,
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

/** The left column: the trigger, the lookup, the AI step and the agent. */
const LeftColumn = ({
  look,
  onOpen,
}: {
  look: Direction;
  onOpen: (id: string) => void;
}) => {
  const { t } = useLingui();
  const steps = useSteps(look);
  const [reader, triage] = useFamily();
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
      {reader === undefined ? null : (
        <AgentCard
          dark={look === "ink"}
          onOpen={() => {
            onOpen(reader.id);
          }}
          spec={reader}
          step="ai"
        />
      )}
      {triage === undefined ? null : (
        <AgentCard
          dark={look === "ink"}
          onOpen={() => {
            onOpen(triage.id);
          }}
          spec={triage}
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
export const DirectionCanvas = ({
  look,
  onOpen,
}: {
  look: Direction;
  onOpen: (id: string) => void;
}) => {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // The right column stands down until its first card is level with the last of the left, so the
  // line between the columns is a short S across the gap, never the canvas's height.
  const rightOffset = useStepDown(canvas, true);
  const lines = useLines(canvas, look, false);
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
          <path
            d={line.d}
            key={line.d}
            {...stylex.props(styles.line, styles.lineFlow)}
          />
        ))}
      </svg>
      <Ends
        ends={lines.flatMap((line) => [line.a, line.b])}
        hovered={hovered}
        kind="port"
      />
      <LeftColumn look={look} onOpen={onOpen} />
      <RightColumn look={look} rightOffset={rightOffset} />
    </div>
  );
};

/** The playground's sections, in order, each with its anchor. */
const useSections = () => {
  const { t } = useLingui();
  return [
    {
      id: "kaarten",
      name: t`Cards on the canvas`,
      line: t`The steps in Referentie and Inkt, joined by their ports.`,
    },
    {
      id: "agent",
      name: t`The agent card`,
      line: t`Calm at rest; under the pointer, Test and Set up take the facts' place.`,
    },
    {
      id: "familie",
      name: t`The family`,
      line: t`One card for every agent, told apart by the colour of its orb.`,
    },
    {
      id: "bouwer",
      name: t`Agent builder`,
      line: t`Choose a light and a colour, then say what it does.`,
    },
    {
      id: "stappen",
      name: t`Steps`,
      line: t`Press + or / for the steps; drag one onto a line.`,
    },
    {
      id: "werkbalk",
      name: t`Toolbar`,
      line: t`Docked on the composer; with the chat open it floats.`,
    },
    {
      id: "opmerkingen",
      name: t`Comments`,
      line: t`Press C, then a place on the canvas; a pin opens its thread.`,
    },
    {
      id: "lijnen",
      name: t`Drawing a line`,
      line: t`Pull a line from a port to the next card; it snaps on.`,
    },
  ];
};

/** A section: its name and one line, then what it shows. */
const Section = ({
  id,
  name,
  line,
  children,
}: {
  id: string;
  name: string;
  line: string;
  children: ReactNode;
}) => (
  <section id={id} {...stylex.props(styles.section)}>
    <div {...stylex.props(styles.intro)}>
      <Heading level={2} size="xs">
        {name}
      </Heading>
      <Text color="muted" size="sm">
        {line}
      </Text>
    </div>
    {children}
  </section>
);

/** The agent card alone: light and ink, at rest and chosen. */
const AgentCards = ({ onOpen }: { onOpen: (id: string) => void }) => {
  const [reader] = useFamily();
  if (reader === undefined) {
    return null;
  }
  return (
    <div {...stylex.props(styles.pairs)}>
      {[false, true].map((dark) => (
        <div
          key={String(dark)}
          {...stylex.props(styles.pair, dark && styles.pairInk)}
        >
          <AgentCard
            dark={dark}
            onOpen={() => {
              onOpen(reader.id);
            }}
            spec={reader}
          />
          <AgentCard
            chosen
            dark={dark}
            onOpen={() => {
              onOpen(reader.id);
            }}
            spec={reader}
          />
        </div>
      ))}
    </div>
  );
};

/** The toolbar docked on the composer: two widths, and the chat to open. */
const Toolbar = ({ chat }: { chat: boolean }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(chat);
  const [dock, setDock] = useState<Dock>("compact");
  return (
    <>
      <div {...stylex.props(styles.switches)}>
        <ToggleGroup
          aria-label={t`Width`}
          onValueChange={(next) => {
            if (next[0] === "compact" || next[0] === "narrow") {
              setDock(next[0]);
            }
          }}
          size="sm"
          value={[dock]}
        >
          <ToggleGroupItem value="compact">{t`Compact`}</ToggleGroupItem>
          <ToggleGroupItem value="narrow">{t`Narrow`}</ToggleGroupItem>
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
      <CanvasStage chat={open} dock={dock} onChat={setOpen} palette />
    </>
  );
};

/** The playground. */
export const Playground = ({
  ed,
  chat = false,
}: {
  /** `?ed=`: the agent open in the editor, by its id. */
  ed?: string;
  /** `?chat=open`: the toolbar's chat open. */
  chat?: boolean;
}) => {
  const { t } = useLingui();
  const sections = useSections();
  const family = useFamily();
  const [editing, setEditing] = useState<string | undefined>(ed);
  const edited = family.find((each) => each.id === editing);
  const named = (id: string) => sections.find((each) => each.id === id);
  const part = (id: string, children: ReactNode) => {
    const section = named(id);
    return section === undefined ? null : (
      <Section id={section.id} line={section.line} name={section.name}>
        {children}
      </Section>
    );
  };
  return (
    <div {...stylex.props(styles.board)}>
      <div {...stylex.props(styles.intro)}>
        <Heading level={1} size="lg">
          {t`Playground`}
        </Heading>
        <Text color="muted">
          {t`What we chose for the workflow canvas, part by part, to keep building on.`}
        </Text>
        <nav aria-label={t`Sections`} {...stylex.props(styles.nav)}>
          {sections.map((each) => (
            <a
              href={`#${each.id}`}
              key={each.id}
              {...stylex.props(styles.navLink)}
            >
              {each.name}
            </a>
          ))}
        </nav>
      </div>
      {part(
        "kaarten",
        <>
          <DirectionCanvas look="reference" onOpen={setEditing} />
          <DirectionCanvas look="ink" onOpen={setEditing} />
        </>
      )}
      {part("agent", <AgentCards onOpen={setEditing} />)}
      {part(
        "familie",
        <>
          <FamilyBoard
            dark={false}
            onOpen={(spec) => {
              setEditing(spec.id);
            }}
          />
          <FamilyBoard
            dark
            onOpen={(spec) => {
              setEditing(spec.id);
            }}
          />
        </>
      )}
      {part("bouwer", <AgentBuilder />)}
      {part("stappen", <CanvasStage openPalette palette />)}
      {part("werkbalk", <Toolbar chat={chat} />)}
      {part(
        "opmerkingen",
        <>
          <CanvasStage comments palette />
          <CommentsListStates />
          <CommentStates />
        </>
      )}
      {part(
        "lijnen",
        <>
          <SnapDemo ground="reference" kind="port" />
          <SnapDemo ground="ink" kind="port" />
        </>
      )}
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
