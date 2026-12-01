import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import { Progress } from "@grasp-os/ui/components/progress";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@grasp-os/ui/components/prompt-input";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowLeftRightIcon,
  FloorPlanIcon,
  Icon,
  LayoutGridIcon,
  MessageCircleIcon,
  MousePointerIcon,
  PanelRightIcon,
  PlayIcon,
  PlusIcon,
  ScanIcon,
  ShareIcon,
  SquareIcon,
  ZoomInIcon,
  ZoomOutIcon,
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
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";

import { GmailLogo } from "../../connections/brand-logos.ts";
import { ExactMark } from "./concept-marks.ts";
import { Ends, flowOf } from "./connectors.tsx";
import type { End } from "./connectors.tsx";
import { Orb } from "./orbs.tsx";
import type { OrbId } from "./orbs.tsx";
import { StepPalette } from "./step-palettes.tsx";
import type { PaletteVariant } from "./step-palettes.tsx";

// The canvas stage (concept/workflow-canvas only): a small real canvas at
// 100% with its composer at the foot, for the toolbar variants (`?tb=`) and
// the step palettes (`?pal=`). Every control works on it: + opens the
// palette, select and pan are modes, comment drops a pin, fit and zoom
// change the drawing, Run plays a simulated run step by step (Stop ends
// it). A step dragged from the palette onto a line opens the line: stubs to
// the two ports, a dashed slot on the column's axis, the cards below easing
// down; let go, it takes the slot, exactly centred.

/** The four toolbars. */
export type ToolbarVariant = "balk" | "composer" | "hoeken" | "rail" | "dock";

/** Every toolbar, in the board's order. */
export const toolbarVariants: readonly ToolbarVariant[] = [
  "balk",
  "composer",
  "hoeken",
  "rail",
  "dock",
];

/** How the docked toolbar sits on the composer: a shelf tucked behind it, or a pill on its edge. */
export type Dock = "a" | "b";

/** Whether `value` names a toolbar. */
export const isToolbarVariant = (value: unknown): value is ToolbarVariant =>
  toolbarVariants.some((each) => each === value);

/** A step as the stage draws it: compact, its mark and its words. */
export interface StageStep {
  id: string;
  title: string;
  subtitle: string;
  logo?: { logo: IconData; name: string };
  orb?: OrbId;
  icon?: IconData;
}

/** What the palette hands the stage when a drag starts. */
export interface Carry {
  step: StageStep;
  /** Where the pointer is, in the window. */
  x: number;
  y: number;
  pointer: number;
  /** Over a line: the window's x the ghost's left edge locks to, on the axis. */
  lock?: number;
}

/** What a palette is given by the stage. */
export interface PaletteProps {
  handleClose: () => void;
  /** A drag starts on an item: the stage follows it. */
  handleCarry: (carry: Carry) => void;
  /** A press on an item: it goes at the end. */
  handleAdd: (step: StageStep) => void;
  /** "Or ask Grasp": the composer takes focus. */
  handleAsk: () => void;
}

const WORLD = 640;
const AXIS = WORLD / 2;
const CARD_W = 320;
const CARD_H = 72;
const GAP = 56;
const TOP = 32;
const PULL = 48;

const SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)";

const styles = stylex.create({
  stage: {
    position: "relative",
    width: "100%",
    height: { default: "40rem", [media.md]: "44rem" },
    overflow: "hidden",
    // Concentric: the bars in its corners (xl) stand space-4 in; the chat's composer (24) space-3.
    borderRadius: `calc(${radius.xl} + ${space["4"]})`,
    cornerShape: radius.shape,
    backgroundColor: "var(--ground)",
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
    touchAction: "none",
    userSelect: "none",
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
  },
  panning: { cursor: "grab" },
  commenting: { cursor: "crosshair" },
  world: {
    position: "absolute",
    top: 0,
    left: "50%",
    width: WORLD,
    height: 1200,
    marginInlineStart: -WORLD / 2,
    transformOrigin: "50% 0",
    transitionProperty: "transform",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  svg: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  line: {
    fill: "none",
    stroke: "var(--flow)",
    strokeWidth: 1.5,
    strokeLinecap: "round",
  },
  card: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: CARD_W,
    height: CARD_H,
    paddingInline: space["4"],
    // Concentric: the tile (lg) stands space-4 in, on every side of its corner.
    borderRadius: `calc(${radius.lg} + ${space["4"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.foreground,
    boxShadow: shadow.md,
    transitionProperty: "top, left, box-shadow",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: SPRING,
  },
  cardLive: {
    boxShadow: `${shadow.md}, 0 0 0 2px color-mix(in oklab, ${colors.mint} 55%, transparent)`,
  },
  ghost: {
    position: "fixed",
    zIndex: 40,
    boxShadow: shadow.lg,
    transitionProperty: "none",
    pointerEvents: "none",
    opacity: 0.96,
  },
  // Over a line: the ghost's centre locks to the axis with the spring.
  ghostLocked: {
    transitionProperty: "left",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: SPRING,
  },
  slot: {
    position: "absolute",
    zIndex: 0,
    boxSizing: "border-box",
    width: CARD_W,
    height: CARD_H,
    borderRadius: `calc(${radius.lg} + ${space["4"]})`,
    cornerShape: radius.shape,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: "var(--flow)",
    backgroundColor: `color-mix(in oklab, var(--flow) 6%, transparent)`,
  },
  tile: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 40,
    height: 40,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    color: colors.mintDeep,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    flexGrow: 1,
  },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  subtitle: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  pin: {
    position: "absolute",
    zIndex: 2,
    display: "grid",
    placeItems: "center",
    width: 28,
    height: 28,
    translate: "-50% -100%",
    borderRadius: `${radius.full} ${radius.full} ${radius.full} 0`,
    backgroundColor: colors.foreground,
    color: colors.background,
    boxShadow: shadow.md,
  },
  // ---- Chrome: where the toolbar and the composer stand ----
  foot: {
    position: "absolute",
    zIndex: 5,
    insetInline: space["4"],
    insetBlockEnd: space["4"],
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    pointerEvents: "none",
  },
  composer: {
    width: "100%",
    maxWidth: "40rem",
    pointerEvents: "auto",
  },
  // A bar of tools: white, raised, the system's full round, its groups a divider apart.
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    padding: space["1"],
    // Concentric with what it holds: Damsko's 32px controls are pills of 16 in the system's
    // squircle, a space-1 in, so the bar is xl (16 + 4 = 20) in the same squircle.
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    pointerEvents: "auto",
  },
  barColumn: { flexDirection: "column" },
  group: { display: "flex", alignItems: "center", gap: space["1"] },
  groupColumn: { flexDirection: "column" },
  divider: { height: space["5"], marginInline: space["1"] },
  dividerColumn: { width: space["5"], marginBlock: space["1"] },
  zoom: {
    minWidth: space["12"],
    textAlign: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
  },
  corner: {
    position: "absolute",
    zIndex: 5,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
  },
  topEnd: { insetBlockStart: space["4"], insetInlineEnd: space["4"] },
  bottomStart: { insetBlockEnd: space["4"], insetInlineStart: space["4"] },
  bottomEnd: { insetBlockEnd: space["4"], insetInlineEnd: space["4"] },
  middleStart: {
    insetBlockStart: "50%",
    insetInlineStart: space["4"],
    translate: "0 -50%",
  },
  // With the palette open the foot stands beside it, never under it.
  footBeside: { insetInlineStart: `calc(19rem + ${space["8"]})` },
  // In the corners variant the composer stands between the two bottom corners.
  footBetween: {
    insetInline: { default: space["4"], [media.md]: "12rem" },
  },
  state: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingInline: space["3"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  progress: { width: space["20"] },
  pushEnd: { marginInlineStart: "auto" },
  // ---- Docked on the composer ----
  // The composer and its shelf: one column, one width, so their edges are flush.
  dockColumn: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    width: "100%",
    // The composer's own width, so the shelf above it is exactly as wide.
    maxWidth: size.promptInputWidth,
    pointerEvents: "auto",
  },
  // a. A shelf with its top corners only, its foot tucked behind the composer's top edge: the
  // composer's radius is 24, the shelf's top corners the same, and the tools stand space-2 in,
  // so their 16 is 24 − 8: concentric.
  shelf: {
    position: "relative",
    zIndex: 0,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    paddingInline: space["2"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: `calc(${space["2"]} + ${radius.promptInputRadius} / 2)`,
    marginBlockEnd: `calc(-1 * ${radius.promptInputRadius} / 2)`,
    borderStartStartRadius: radius.promptInputRadius,
    borderStartEndRadius: radius.promptInputRadius,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
  },
  // The composer over the shelf's foot.
  over: { position: "relative", zIndex: 1 },
  // b. A pill centred on the composer's top edge, half over it.
  pillDock: {
    position: "absolute",
    width: "max-content",
    zIndex: 2,
    // Its centre on the composer's top edge: the room kept above the composer.
    insetBlockStart: space["5"],
    insetInlineStart: "50%",
    translate: "-50% -50%",
  },
  // Room above the composer for the pill's upper half.
  pillRoom: { paddingBlockStart: space["5"] },
  spread: { flexGrow: 1, justifyContent: "center" },
  // The chat, open at the stage's end, flush to its edges: its outer corners are the stage's own,
  // and the composer in its foot stands space-3 in from the stage's corner (24 = 36 − 12).
  chat: {
    position: "absolute",
    zIndex: 6,
    insetBlock: 0,
    insetInlineEnd: 0,
    display: "flex",
    flexDirection: "column",
    width: "22rem",
    overflow: "hidden",
    backgroundColor: colors.card,
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  chatBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    flexGrow: 1,
    padding: space["4"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  chatFoot: { padding: space["3"] },
  chatHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBlockStart: space["3"],
    paddingInline: space["4"],
  },
  footBesideChat: { insetInlineEnd: `calc(22rem + ${space["4"]})` },
  wide: { display: { default: "none", [media.md]: "flex" } },
  narrow: { display: { default: "flex", [media.md]: "none" } },
  palette: {
    position: "absolute",
    zIndex: 20,
    insetBlockStart: space["4"],
    insetInlineStart: space["4"],
    insetBlockEnd: space["4"],
    display: "flex",
  },
});

const place = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
  world: (zoom: number, x: number, y: number) => ({
    transform: `translate(${String(x)}px, ${String(y)}px) scale(${String(zoom)})`,
  }),
});

/** The stage's first steps: a trigger, an AI step, an action. */
const useStartSteps = (): StageStep[] => {
  const { t } = useLingui();
  return [
    {
      id: "trigger",
      title: t`When an invoice arrives`,
      subtitle: t`Gmail · Trigger`,
      logo: { logo: GmailLogo, name: "Gmail" },
    },
    {
      id: "reader",
      title: t`Invoice reader`,
      subtitle: t`AI step · Mistral Small`,
      orb: "door",
    },
    {
      id: "exact",
      title: t`Look the supplier up in Exact`,
      subtitle: t`Exact · Action`,
      logo: { logo: ExactMark, name: "Exact" },
    },
  ];
};

/** A step's mark: the app's logo, the agent's orb, or the kind's icon. */
const Mark = ({ step }: { step: StageStep }) => {
  if (step.orb !== undefined) {
    return <Orb orb={step.orb} size="md" />;
  }
  return (
    <span {...stylex.props(styles.tile)}>
      {step.logo === undefined ? (
        <Icon icon={step.icon ?? PlusIcon} />
      ) : (
        <BrandIcon
          decorative
          logo={step.logo.logo}
          name={step.logo.name}
          size="default"
          tile={false}
        />
      )}
    </span>
  );
};

/** A step's compact card: what the canvas draws, and what a drag carries. */
export const CompactCard = ({ step }: { step: StageStep }) => (
  <>
    <Mark step={step} />
    <span {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.title)}>{step.title}</span>
      <span {...stylex.props(styles.subtitle)}>{step.subtitle}</span>
    </span>
  </>
);

/** The top of card `index`, with the line opened after `open` (or none). */
const topOf = (index: number, open: number | null) =>
  TOP +
  index * (CARD_H + GAP) +
  (open !== null && index > open ? CARD_H + GAP : 0);

/** The line (or the gap) a carried step is over: after which card, if any. */
const gapUnder = (
  x: number,
  y: number,
  count: number,
  open: number | null
): number | null => {
  if (Math.abs(x - AXIS) > PULL) {
    return null;
  }
  for (let index = 0; index < count - 1; index += 1) {
    const from = topOf(index, open) + CARD_H;
    const to = topOf(index + 1, open);
    if (y > from - 8 && y < to + 8) {
      return index;
    }
  }
  return null;
};

/** How a run stands: not running, at step `at`, or done. */
type Run = { at: number } | "done" | null;

/** The run's simulation: one step lit after another. */
const useRun = (count: number, start: boolean) => {
  const [run, setRun] = useState<Run>(start ? { at: 1 } : null);
  useEffect(() => {
    if (run === null || run === "done" || start) {
      return () => {
        // Nothing runs, or the board holds it still for a picture.
      };
    }
    const timer = setTimeout(() => {
      setRun(run.at + 1 >= count ? "done" : { at: run.at + 1 });
    }, 900);
    return () => {
      clearTimeout(timer);
    };
  }, [run, count, start]);
  return [run, setRun] as const;
};

/** What every toolbar is handed: the stage's state and its acts. */
interface Tools {
  mode: string;
  setMode: (mode: string) => void;
  zoom: number;
  zoomBy: (step: number) => void;
  handleFit: () => void;
  run: Run;
  handlePlay: () => void;
  handleStop: () => void;
  progress: number;
  readOnly: boolean;
  paletteOpen: boolean;
  handleTogglePalette: () => void;
  handleLayout: () => void;
}

/** + : opens the step palette. */
const AddButton = ({ tools }: { tools: Tools }) => {
  const { t } = useLingui();
  return (
    <Button
      aria-label={t`Add a step`}
      aria-pressed={tools.paletteOpen}
      disabled={tools.readOnly}
      onClick={tools.handleTogglePalette}
      size="icon-sm"
      tooltip={t`Add a step · / or +`}
      variant={tools.paletteOpen ? "secondary" : "ghost"}
    >
      <Icon icon={PlusIcon} />
    </Button>
  );
};

/** Select, pan and comment: one mode at a time. */
const Modes = ({
  tools,
  column = false,
}: {
  tools: Tools;
  column?: boolean;
}) => {
  const { t } = useLingui();
  const modes = [
    { id: "select", icon: MousePointerIcon, name: t`Select · V` },
    { id: "pan", icon: ArrowLeftRightIcon, name: t`Move the canvas · H` },
    { id: "comment", icon: MessageCircleIcon, name: t`Comment · C` },
  ];
  return (
    <ToggleGroup
      aria-label={t`Mode`}
      disabled={tools.readOnly}
      onValueChange={(next) => {
        const [value] = next;
        if (value !== undefined) {
          tools.setMode(value);
        }
      }}
      orientation={column ? "vertical" : "horizontal"}
      size="sm"
      value={[tools.mode]}
    >
      {modes.map((mode) => (
        <ToggleGroupItem aria-label={mode.name} key={mode.id} value={mode.id}>
          <Icon icon={mode.icon} />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

/** Fit, zoom out, the zoom as a figure, zoom in. */
const Zoom = ({ tools, map = false }: { tools: Tools; map?: boolean }) => {
  const { t, i18n } = useLingui();
  return (
    <div {...stylex.props(styles.group)}>
      <Button
        aria-label={t`Fit to the screen`}
        onClick={tools.handleFit}
        size="icon-sm"
        tooltip={t`Fit to the screen · Shift+1`}
        variant="ghost"
      >
        <Icon icon={ScanIcon} />
      </Button>
      {map ? (
        <Button
          aria-label={t`Overview map`}
          size="icon-sm"
          tooltip={t`Overview map · M`}
          variant="ghost"
        >
          <Icon icon={FloorPlanIcon} />
        </Button>
      ) : null}
      <Button
        aria-label={t`Zoom out`}
        disabled={tools.zoom <= 0.5}
        onClick={() => {
          tools.zoomBy(-0.1);
        }}
        size="icon-sm"
        tooltip={t`Zoom out · ⌘−`}
        variant="ghost"
      >
        <Icon icon={ZoomOutIcon} />
      </Button>
      <span aria-live="polite" {...stylex.props(styles.zoom)}>
        {new Intl.NumberFormat(i18n.locale, { style: "percent" }).format(
          tools.zoom
        )}
      </span>
      <Button
        aria-label={t`Zoom in`}
        disabled={tools.zoom >= 1.5}
        onClick={() => {
          tools.zoomBy(0.1);
        }}
        size="icon-sm"
        tooltip={t`Zoom in · ⌘+`}
        variant="ghost"
      >
        <Icon icon={ZoomInIcon} />
      </Button>
    </div>
  );
};

/** Run, or Stop with its progress while it runs. */
const RunButton = ({ tools }: { tools: Tools }) => {
  const { t } = useLingui();
  if (tools.run !== null && tools.run !== "done") {
    return (
      <div {...stylex.props(styles.group)}>
        <Progress
          aria-label={t`How far the run is`}
          size="sm"
          style={styles.progress}
          value={tools.progress}
        />
        <Button onClick={tools.handleStop} size="sm" variant="outline">
          <Icon icon={SquareIcon} />
          {t({ message: "Stop", context: "stop a workflow run" })}
        </Button>
      </div>
    );
  }
  return (
    <Button
      disabled={tools.readOnly}
      onClick={tools.handlePlay}
      size="sm"
      tooltip={
        tools.readOnly
          ? t`You are looking at a run: nothing changes here`
          : t`Run it once with a test invoice · ⌘↵`
      }
    >
      <Icon icon={PlayIcon} />
      {t({ message: "Run", context: "run a workflow once" })}
    </Button>
  );
};

/** The run's state in words: running now, or when it last ran. */
const RunState = ({ tools }: { tools: Tools }) => {
  const { t } = useLingui();
  if (tools.run !== null && tools.run !== "done") {
    return (
      <span {...stylex.props(styles.state)}>
        <Badge loading size="sm" variant="info">
          {t({ message: "Running", context: "a workflow step's status" })}
        </Badge>
      </span>
    );
  }
  return (
    <span {...stylex.props(styles.state)}>
      <Badge dot size="sm" variant="success">
        {tools.run === "done" ? t`Last run just now` : t`Last run 2 min ago`}
      </Badge>
    </span>
  );
};

/** A divider between two groups, as tall as their icons. */
const Divide = ({ column = false }: { column?: boolean }) => (
  <Separator
    orientation={column ? "horizontal" : "vertical"}
    style={column ? styles.dividerColumn : styles.divider}
  />
);

/** On a phone the bar keeps + and Run; the rest goes into its menu. */
const More = ({ tools }: { tools: Tools }) => {
  const { t } = useLingui();
  return (
    <DropdownMenuMore
      aria-label={t`More tools`}
      items={[
        {
          label: t`Select · V`,
          icon: MousePointerIcon,
          onSelect: () => {
            tools.setMode("select");
          },
        },
        {
          label: t`Move the canvas · H`,
          icon: ArrowLeftRightIcon,
          onSelect: () => {
            tools.setMode("pan");
          },
        },
        {
          label: t`Comment · C`,
          icon: MessageCircleIcon,
          onSelect: () => {
            tools.setMode("comment");
          },
        },
        {
          label: t`Fit to the screen · Shift+1`,
          icon: ScanIcon,
          onSelect: tools.handleFit,
        },
      ]}
    />
  );
};

/** a. Zwevende balk: one floating bar over the composer, its groups a divider apart. */
const FloatingBar = ({ tools }: { tools: Tools }) => (
  <div data-toolbar="balk" {...stylex.props(styles.bar)}>
    <AddButton tools={tools} />
    <Divide />
    <div {...stylex.props(styles.group, styles.wide)}>
      <Modes tools={tools} />
      <Divide />
      <Zoom tools={tools} />
      <Divide />
    </div>
    <div {...stylex.props(styles.group, styles.narrow)}>
      <More tools={tools} />
    </div>
    <RunButton tools={tools} />
  </div>
);

/** b. Samengevoegd: + and the modes at the composer bar's start, so the foot is one object. */
const ComposerStart = ({ tools }: { tools: Tools }) => (
  <>
    <AddButton tools={tools} />
    <div {...stylex.props(styles.group, styles.wide)}>
      <Modes tools={tools} />
    </div>
    <div {...stylex.props(styles.group, styles.narrow)}>
      <More tools={tools} />
    </div>
  </>
);

/** b. Samengevoegd: zoom and Run at the bar's end, before Send. */
const ComposerEnd = ({ tools }: { tools: Tools }) => (
  <div data-toolbar="composer" {...stylex.props(styles.group, styles.pushEnd)}>
    <div {...stylex.props(styles.group, styles.wide)}>
      <Zoom tools={tools} />
      <Divide />
    </div>
    <RunButton tools={tools} />
  </div>
);

/** c. Hoeken: zoom bottom-left, the run top-right, the composer between. */
const Corners = ({ tools }: { tools: Tools }) => {
  const { t } = useLingui();
  return (
    <>
      <div
        data-toolbar="hoeken"
        {...stylex.props(styles.corner, styles.bottomStart, styles.wide)}
      >
        <div {...stylex.props(styles.bar)}>
          <Zoom map tools={tools} />
        </div>
      </div>
      <div {...stylex.props(styles.corner, styles.topEnd)}>
        <div {...stylex.props(styles.bar)}>
          <RunState tools={tools} />
          <Button size="sm" variant="ghost">
            <Icon icon={ShareIcon} />
            {t({ message: "Share", context: "share a workflow" })}
          </Button>
          <RunButton tools={tools} />
        </div>
      </div>
    </>
  );
};

/** d. Verticale rail: the tools down the left edge, zoom bottom-right, the run top-right. */
const Rail = ({ tools }: { tools: Tools }) => {
  const { t } = useLingui();
  return (
    <>
      <div
        data-toolbar="rail"
        {...stylex.props(styles.corner, styles.middleStart)}
      >
        <div {...stylex.props(styles.bar, styles.barColumn)}>
          <AddButton tools={tools} />
          <Divide column />
          <Modes column tools={tools} />
          <Divide column />
          <Button
            aria-label={t`Tidy the layout`}
            disabled={tools.readOnly}
            onClick={tools.handleLayout}
            size="icon-sm"
            tooltip={t`Tidy the layout · Shift+L`}
            variant="ghost"
          >
            <Icon icon={LayoutGridIcon} />
          </Button>
        </div>
      </div>
      <div {...stylex.props(styles.corner, styles.bottomEnd, styles.wide)}>
        <div {...stylex.props(styles.bar)}>
          <Zoom tools={tools} />
        </div>
      </div>
      <div {...stylex.props(styles.corner, styles.topEnd)}>
        <div {...stylex.props(styles.bar)}>
          <RunState tools={tools} />
          <RunButton tools={tools} />
        </div>
      </div>
    </>
  );
};

/** The composer at the canvas's foot, as the product has it when the chat is closed. */
const Composer = ({
  start,
  end,
  onFocusRef,
  onSend,
}: {
  /** Sends: the board opens the chat with what was written. */
  onSend?: () => void;
  /** Tools at the bar's start, after its own. */
  start?: ReactNode;
  /** Tools at the bar's end, before Send. */
  end?: ReactNode;
  onFocusRef: (element: HTMLElement | null) => void;
}) => {
  const { t } = useLingui();
  return (
    <div ref={onFocusRef} {...stylex.props(styles.composer)}>
      <PromptInput
        onSubmit={() => {
          // The board sends nothing anywhere; a send only opens the chat.
          onSend?.();
        }}
      >
        <PromptInputBody>
          <PromptInputTextarea
            aria-label={t`Message`}
            placeholder={t`Ask Grasp to change this workflow`}
          />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools>{start}</PromptInputTools>
          {end}
          <PromptInputSubmit />
        </PromptInputFooter>
      </PromptInput>
    </div>
  );
};

/** The stage's keys: V, H, C, Shift+1, ⌘+ and ⌘−, ⌘↵, / and +. */
const useKeys = (active: boolean, tools: Tools) => {
  useEffect(() => {
    if (!active) {
      return () => {
        // Another stage, or none, has the keys.
      };
    }
    const keys = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("input, textarea, [contenteditable]") !== null
      ) {
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      const acts: Record<string, () => void> = {
        v: () => {
          tools.setMode("select");
        },
        h: () => {
          tools.setMode("pan");
        },
        c: () => {
          tools.setMode("comment");
        },
        "/": tools.handleTogglePalette,
        "+": meta
          ? () => {
              tools.zoomBy(0.1);
            }
          : tools.handleTogglePalette,
        "=": () => {
          if (meta) {
            tools.zoomBy(0.1);
          }
        },
        "-": () => {
          if (meta) {
            tools.zoomBy(-0.1);
          }
        },
        "!": tools.handleFit,
        Enter: () => {
          if (meta) {
            tools.handlePlay();
          }
        },
      };
      const act = acts[event.key];
      if (act !== undefined) {
        event.preventDefault();
        act();
      }
    };
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("keydown", keys);
    };
  }, [active, tools]);
};

/** The ends of every card: in at the top, out at the foot, on the axis. */
const endsOf = (steps: StageStep[], over: number | null): End[] =>
  steps.flatMap((step, index) => {
    const top = topOf(index, over);
    const end = (side: "top" | "bottom", y: number): End => ({
      id: `${step.id}:${side === "top" ? "in" : "out"}`,
      x: AXIS,
      y,
      side,
      step: step.id,
      dark: false,
      joined: true,
    });
    return [
      ...(index > 0 ? [end("top", top)] : []),
      ...(index < steps.length - 1 ? [end("bottom", top + CARD_H)] : []),
    ];
  });

/** The lines: straight down the axis; the one a step is over opened into two stubs. */
const pathsOf = (steps: StageStep[], over: number | null): string[] =>
  steps.slice(0, -1).flatMap((_, index) => {
    const from = topOf(index, over) + CARD_H;
    const to = topOf(index + 1, over);
    const ax = String(AXIS);
    return over === index
      ? [
          `M ${ax} ${String(from)} L ${ax} ${String(from + 16)}`,
          `M ${ax} ${String(to - 16)} L ${ax} ${String(to)}`,
        ]
      : [`M ${ax} ${String(from)} L ${ax} ${String(to)}`];
  });

/** The carried step, as its compact card: under the pointer, or locked to the axis over a line. */
const Ghost = ({ carry }: { carry: Carry }) => (
  <div
    data-stage-ghost=""
    {...stylex.props(
      styles.card,
      styles.ghost,
      carry.lock !== undefined && styles.ghostLocked,
      place.at(carry.lock ?? carry.x - CARD_W / 2, carry.y - CARD_H / 2)
    )}
  >
    <CompactCard step={carry.step} />
  </div>
);

/** The docked toolbar's tools: + and the modes at the start, zoom in the middle, Run at the end. */
const DockTools = ({ tools }: { tools: Tools }) => (
  <>
    <AddButton tools={tools} />
    <div {...stylex.props(styles.group, styles.wide)}>
      <Modes tools={tools} />
    </div>
    <div {...stylex.props(styles.group, styles.wide, styles.spread)}>
      <Zoom tools={tools} />
    </div>
    <div {...stylex.props(styles.group, styles.narrow, styles.spread)}>
      <More tools={tools} />
    </div>
    <RunButton tools={tools} />
  </>
);

/** The composer's own +: a file to the message, as the product's composer has it. */
const Attach = () => {
  const { t } = useLingui();
  return (
    <Button aria-label={t`Add a file`} size="icon-sm" variant="ghost">
      <Icon icon={PlusIcon} />
    </Button>
  );
};

/** Gedockt: the toolbar on the composer, a shelf tucked behind it (a) or a pill on its edge (b). */
const Docked = ({
  dock,
  tools,
  onShelf,
  onComposer,
  onSend,
}: {
  dock: Dock;
  tools: Tools;
  onShelf: (element: HTMLElement | null) => void;
  onComposer: (element: HTMLElement | null) => void;
  onSend: () => void;
}) => (
  <div
    data-dock={dock}
    {...stylex.props(styles.dockColumn, dock === "b" && styles.pillRoom)}
  >
    {dock === "a" ? (
      <div data-toolbar="dock" ref={onShelf} {...stylex.props(styles.shelf)}>
        <DockTools tools={tools} />
      </div>
    ) : (
      <div
        data-toolbar="dock"
        ref={onShelf}
        {...stylex.props(styles.bar, styles.pillDock)}
      >
        <DockTools tools={tools} />
      </div>
    )}
    <div {...stylex.props(styles.over)}>
      <Composer onFocusRef={onComposer} onSend={onSend} start={<Attach />} />
    </div>
  </div>
);

/** The chat, open at the stage's end: what was asked, Grasp's answer, and the composer under them. */
const ChatPanel = ({
  onClose,
  onComposer,
}: {
  onClose: () => void;
  onComposer: (element: HTMLElement | null) => void;
}) => {
  const { t } = useLingui();
  return (
    <aside aria-label={t`Chat`} data-chat="" {...stylex.props(styles.chat)}>
      <div {...stylex.props(styles.chatHead)}>
        <span {...stylex.props(styles.title)}>{t`Chat`}</span>
        <Button
          aria-label={t`Close the chat`}
          onClick={onClose}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={PanelRightIcon} />
        </Button>
      </div>
      <div {...stylex.props(styles.chatBody)}>
        <Text size="sm">{t`Add an approval before the supplier is looked up.`}</Text>
        <Text color="muted" size="sm">
          {t`I put "Ask for approval" between the invoice reader and Exact. Run it once to see it ask.`}
        </Text>
      </div>
      <div {...stylex.props(styles.chatFoot)}>
        <Composer onFocusRef={onComposer} start={<Attach />} />
      </div>
    </aside>
  );
};

/** The stage's chrome: its toolbar where the variant puts it, and the composer at the foot. */
const Chrome = ({
  toolbar,
  tools,
  beside,
  onComposer,
  dock,
  chat,
  onChat,
  onShelf,
}: {
  dock: Dock;
  /** The chat stands open at the stage's end (the docked variant). */
  chat: boolean;
  onChat: (open: boolean) => void;
  onShelf: (element: HTMLElement | null) => void;
  /** The palette stands open at the start edge: the foot moves beside it. */
  beside: boolean;
  toolbar: ToolbarVariant;
  tools: Tools;
  onComposer: (element: HTMLElement | null) => void;
}) => {
  const merged = toolbar === "composer";
  if (toolbar === "dock") {
    return (
      <>
        {chat ? (
          <ChatPanel
            onClose={() => {
              onChat(false);
            }}
            onComposer={onComposer}
          />
        ) : null}
        <div
          {...stylex.props(
            styles.foot,
            beside && styles.footBeside,
            chat && styles.footBesideChat
          )}
        >
          {chat ? (
            <div
              data-toolbar="dock"
              ref={onShelf}
              {...stylex.props(styles.bar)}
            >
              <DockTools tools={tools} />
            </div>
          ) : (
            <Docked
              dock={dock}
              onComposer={onComposer}
              onSend={() => {
                onChat(true);
              }}
              onShelf={onShelf}
              tools={tools}
            />
          )}
        </div>
      </>
    );
  }
  return (
    <>
      {toolbar === "hoeken" ? <Corners tools={tools} /> : null}
      {toolbar === "rail" ? <Rail tools={tools} /> : null}
      <div
        {...stylex.props(
          styles.foot,
          toolbar === "hoeken" && styles.footBetween,
          beside && styles.footBeside
        )}
      >
        {toolbar === "balk" ? <FloatingBar tools={tools} /> : null}
        <Composer
          end={merged ? <ComposerEnd tools={tools} /> : undefined}
          onFocusRef={onComposer}
          start={merged ? <ComposerStart tools={tools} /> : undefined}
        />
      </div>
    </>
  );
};

/** The toolbar's move between the composer and the floating bar: it plays from where it stood
 * (FLIP), with the spring, over Damsko's ui time; with reduced motion it is simply there. The bar
 * is a new element in its new place, so the move runs when the element changes, from where the
 * last one stood. */
const useFlip = (element: HTMLElement | null) => {
  const last = useRef<{ node: HTMLElement; box: DOMRect } | null>(null);
  useLayoutEffect(() => {
    if (element === null) {
      return;
    }
    const to = element.getBoundingClientRect();
    const from = last.current;
    last.current = { node: element, box: to };
    if (
      from === null ||
      from.node === element ||
      to.width === 0 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    element.animate(
      [
        {
          transformOrigin: "top left",
          transform: `translate(${String(from.box.left - to.left)}px, ${String(from.box.top - to.top)}px) scale(${String(from.box.width / to.width)}, ${String(from.box.height / to.height)})`,
        },
        { transformOrigin: "top left", transform: "none" },
      ],
      { duration: 300, easing: SPRING }
    );
  }, [element]);
};

/** The stage: a canvas at 100%, its composer, a toolbar, and a palette when one is given. */
export const CanvasStage = ({
  toolbar,
  palette,
  dark = false,
  readOnly = false,
  running = false,
  openPalette = false,
  dock = "a",
  chat = false,
  onChat,
}: {
  /** The docked variant: a shelf (a) or a pill (b). */
  dock?: Dock;
  /** The chat stands open (the docked variant); the board holds it. */
  chat?: boolean;
  onChat?: (open: boolean) => void;
  toolbar: ToolbarVariant;
  /** The step palette it opens. */
  palette?: PaletteVariant;
  dark?: boolean;
  /** A run looked at: nothing on the canvas can change. */
  readOnly?: boolean;
  /** Open with a run under way, held still for a picture. */
  running?: boolean;
  /** Open with the palette open. */
  openPalette?: boolean;
}) => {
  const first = useStartSteps();
  const [steps, setSteps] = useState<StageStep[]>(first);
  const [mode, setMode] = useState("select");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<[number, number]>([0, 0]);
  const [pins, setPins] = useState<[number, number][]>([]);
  const [paletteOpen, setPaletteOpen] = useState(openPalette);
  const [carry, setCarry] = useState<Carry | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [run, setRun] = useRun(steps.length, running);
  const world = useRef<HTMLDivElement | null>(null);
  const [composer, setComposer] = useState<HTMLElement | null>(null);
  const [shelf, setShelf] = useState<HTMLElement | null>(null);
  useFlip(shelf);
  const grab = useRef<[number, number] | null>(null);
  const inWorld = (x: number, y: number): [number, number] => {
    const box = world.current?.getBoundingClientRect();
    if (box === undefined) {
      return [x, y];
    }
    return [(x - box.left) / zoom, (y - box.top) / zoom];
  };
  const tools: Tools = {
    mode,
    setMode,
    zoom,
    zoomBy: (step) => {
      setZoom((now) =>
        Math.min(1.5, Math.max(0.5, Math.round((now + step) * 10) / 10))
      );
    },
    handleFit: () => {
      setZoom(1);
      setPan([0, 0]);
    },
    run,
    handlePlay: () => {
      setRun({ at: 0 });
    },
    handleStop: () => {
      setRun(null);
    },
    progress:
      run === null || run === "done" ? 0 : ((run.at + 1) / steps.length) * 100,
    readOnly,
    paletteOpen,
    handleTogglePalette: () => {
      setPaletteOpen((now) => !now);
    },
    handleLayout: () => {
      setPan([0, 0]);
    },
  };
  useKeys(hovered, tools);
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (carry !== null) {
      const [x, y] = inWorld(event.clientX, event.clientY);
      const gap = gapUnder(x, y, steps.length, over);
      const left = world.current?.getBoundingClientRect().left ?? 0;
      setCarry({
        ...carry,
        x: event.clientX,
        y: event.clientY,
        lock: gap === null ? undefined : left + (AXIS - CARD_W / 2) * zoom,
      });
      setOver(gap);
      return;
    }
    if (grab.current !== null && mode === "pan") {
      const [x, y] = grab.current;
      setPan(([px, py]) => [px + event.clientX - x, py + event.clientY - y]);
      grab.current = [event.clientX, event.clientY];
    }
  };
  const release = () => {
    grab.current = null;
    if (carry === null) {
      return;
    }
    if (over !== null) {
      const placed = {
        ...carry.step,
        id: `${carry.step.id}-${String(steps.length)}`,
      };
      setSteps((now) => [
        ...now.slice(0, over + 1),
        placed,
        ...now.slice(over + 1),
      ]);
    }
    setCarry(null);
    setOver(null);
  };
  const ends = endsOf(steps, over);
  const paths = pathsOf(steps, over);
  const live = run !== null && run !== "done" ? run.at : null;
  return (
    <div
      data-stage={toolbar}
      onPointerDown={(event) => {
        if (mode === "pan") {
          grab.current = [event.clientX, event.clientY];
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        if (mode === "comment" && event.target === event.currentTarget) {
          setPins((now) => [...now, inWorld(event.clientX, event.clientY)]);
        }
      }}
      onPointerEnter={() => {
        setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
      onPointerMove={move}
      onPointerUp={release}
      {...stylex.props(
        styles.stage,
        flowOf(dark ? "ink" : "reference"),
        mode === "pan" && styles.panning,
        mode === "comment" && styles.commenting
      )}
    >
      <div
        ref={world}
        {...stylex.props(styles.world, place.world(zoom, pan[0], pan[1]))}
      >
        <svg aria-hidden="true" {...stylex.props(styles.svg)}>
          {paths.map((d) => (
            <path d={d} key={d} {...stylex.props(styles.line)} />
          ))}
        </svg>
        {over === null ? null : (
          <span
            aria-hidden="true"
            data-stage-slot=""
            {...stylex.props(
              styles.slot,
              place.at(AXIS - CARD_W / 2, topOf(over + 1, null))
            )}
          />
        )}
        {steps.map((step, index) => (
          <div
            data-mini={step.id}
            key={step.id}
            {...stylex.props(
              styles.card,
              live === index && styles.cardLive,
              place.at(AXIS - CARD_W / 2, topOf(index, over))
            )}
          >
            <CompactCard step={step} />
          </div>
        ))}
        <Ends ends={ends} hovered={null} kind="port" />
        {pins.map(([x, y]) => (
          <span
            aria-hidden="true"
            key={`${String(x)}:${String(y)}`}
            {...stylex.props(styles.pin, place.at(x, y))}
          >
            <Icon icon={MessageCircleIcon} />
          </span>
        ))}
      </div>
      {carry === null ? null : <Ghost carry={carry} />}
      {paletteOpen && palette !== undefined ? (
        <div {...stylex.props(styles.palette)}>
          <StepPalette
            palette={{
              handleClose: () => {
                setPaletteOpen(false);
              },
              handleCarry: (next) => {
                setCarry(next);
              },
              handleAdd: (step) => {
                setSteps((now) => [
                  ...now,
                  { ...step, id: `${step.id}-${String(now.length)}` },
                ]);
              },
              handleAsk: () => {
                composer
                  ?.querySelector<HTMLElement>("[contenteditable], textarea")
                  ?.focus();
              },
            }}
            variant={palette}
          />
        </div>
      ) : null}
      <Chrome
        beside={paletteOpen && palette !== undefined}
        chat={chat}
        dock={dock}
        onChat={(open) => {
          onChat?.(open);
        }}
        onShelf={setShelf}
        onComposer={setComposer}
        toolbar={toolbar}
        tools={tools}
      />
    </div>
  );
};
