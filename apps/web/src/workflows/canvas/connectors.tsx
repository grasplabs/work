import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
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
import type { PointerEvent as ReactPointerEvent } from "react";

import { GmailLogo, ShopifyLogo } from "../../connections/brand-logos.ts";
import { motion } from "../../frame/motion.stylex.ts";
import { AppMark, apps } from "./app-mark.tsx";
import type { App } from "./app-mark.tsx";
import { flowVars } from "./canvas.stylex.ts";

// The connector as part of the card (`/workflows/card-lab?r=3&cn=…`,
// concept/workflow-canvas only). Four ways a line meets a card, every one
// drawn on the card's own edge, its centre exactly on it:
//
//   port   a small port seated on the edge: the card's surface inside, the
//          card's border round it; empty while free, a dot in it once joined
//   notch  a small bite out of the edge, no ring: the line runs into it
//   flush  no socket: the line ends on the edge with a round cap, and a short
//          light on the edge says where
//   tab    a tiny capsule in the card's own tone, the line out of its middle
//
// The line is ${size.lineStrong} in a soft flow tone, never heavier than the port's ring.
// Snapping: within 24px the end is pulled to the port, which grows and
// glows; let go, it settles with a short spring and fills. Damsko has no
// spring curve yet: the one used here (an overshoot of the ease) is a Damsko
// request, over its `ui` duration (250ms).

/** The four connector styles. */
export type ConnectorStyle = "port" | "notch" | "flush" | "tab";

/** Every style, in the board's order. */
export const connectorStyles: readonly ConnectorStyle[] = [
  "port",
  "notch",
  "flush",
  "tab",
];

/** Whether `value` names a style. */
export const isConnectorStyle = (value: unknown): value is ConnectorStyle =>
  connectorStyles.some((each) => each === value);

/** Which edge of its card an end stands on. */
export type Side = "top" | "bottom" | "left" | "right";

/** One end of a line: where it is, which edge, on what card. */
export interface End {
  id: string;
  x: number;
  y: number;
  side: Side;
  /** The card's step id, so the card's hover reaches its ports. */
  step: string;
  /** The card is ink: the port takes the ink's surface. */
  dark: boolean;
  joined: boolean;
}

/** The look a board draws in: Referentie's light canvas or Inkt's. */
export type Ground = "reference" | "ink";

// The sockets' sizes: smaller than any Damsko size token (its smallest dot, severityDot, is 6px;
// its smallest icon, iconSm, 16px).
const PORT = 10;
const NOTCH = 14;
// A joined port's dot, its radius and the edge it fades over. No Damsko token is a dot this size.
const DOT = "2px";
const DOT_EDGE = "2.5px";
// The flush light and the tab: a bar two hairlines thick, a capsule a space-1 and a hairline each
// side tall. Damsko has no token for either.
const BAR = `calc(2 * ${size.hairline})`;
const TAB = `calc(${space["1"]} + 2 * ${size.hairline})`;
// The demo's cards: a compact card's width and height (layoutOf reads them too).
const WIDTH = 260;
const HEIGHT = 72;
// The snapping demo's room. Damsko has no size token for a canvas.
const STAGE_WIDTH = "40rem";
const STAGE_HEIGHT = "30rem";

const styles = stylex.create({
  end: {
    position: "absolute",
    zIndex: 3,
    boxSizing: "border-box",
    pointerEvents: "none",
    // The individual property, not `transform`: CSS applies `scale` before `transform`, so a
    // scaled port would carry its -50% shift scaled with it and leave the anchor. With `translate`
    // the shift comes first and the scale grows the port about its own centre, on the anchor.
    translate: "-50% -50%",
    transitionProperty: "width, height, box-shadow, background-color, scale",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  // Seated port: the card's surface, the card's border, centred on the edge.
  port: {
    width: PORT,
    height: PORT,
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: `inset 0 0 0 ${size.lineStrong} ${flowVars.ring}`,
  },
  portInk: {
    backgroundColor: colors.brandInk,
    boxShadow: `inset 0 0 0 ${size.lineStrong} color-mix(in oklab, ${colors.brandMint} 55%, transparent)`,
  },
  // Joined: a dot in its centre in the flow's tone.
  portJoined: {
    backgroundImage: `radial-gradient(circle, ${flowVars.flow} 0 ${DOT}, transparent ${DOT_EDGE})`,
  },
  portHover: {
    scale: 1.3,
    boxShadow: `inset 0 0 0 ${size.lineStrong} ${flowVars.flow}`,
  },
  portSnap: {
    scale: 1.6,
    boxShadow: `inset 0 0 0 ${size.lineStrong} ${flowVars.flow}, 0 0 0 ${space["1"]} color-mix(in oklab, ${flowVars.flow} 22%, transparent), 0 0 ${space["3"]} color-mix(in oklab, ${flowVars.flow} 45%, transparent)`,
  },
  // Notch: a bite of the canvas's ground out of the edge, only the card's half of it shown.
  notch: {
    width: NOTCH,
    height: NOTCH,
    borderRadius: radius.full,
    backgroundColor: flowVars.ground,
    boxShadow: `inset 0 0 0 ${size.hairline} ${flowVars.ring}`,
  },
  notchInk: {
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 40%, transparent)`,
  },
  notchHover: {
    scale: 1.2,
    boxShadow: `inset 0 0 0 ${size.lineStrong} ${flowVars.flow}`,
  },
  top: { clipPath: "inset(50% 0 0 0)" },
  bottom: { clipPath: "inset(0 0 50% 0)" },
  left: { clipPath: "inset(0 0 0 50%)" },
  right: { clipPath: "inset(0 50% 0 0)" },
  // Flush: a short light on the edge.
  flush: {
    width: space["4"],
    height: BAR,
    borderRadius: radius.full,
    backgroundColor: `color-mix(in oklab, ${flowVars.flow} 55%, transparent)`,
  },
  flushSide: { width: BAR, height: space["4"] },
  flushHover: {
    backgroundColor: flowVars.flow,
    boxShadow: `0 0 ${space["2"]} color-mix(in oklab, ${flowVars.flow} 50%, transparent)`,
  },
  // Tab: a tiny capsule in the card's tone, the line out of its middle.
  tab: {
    width: space["4"],
    height: TAB,
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: `inset 0 0 0 ${size.hairline} ${flowVars.ring}, ${shadow.sm}`,
  },
  tabSide: { width: TAB, height: space["4"] },
  tabInk: {
    backgroundColor: colors.brandInk,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 50%, transparent)`,
  },
  tabJoined: {
    backgroundImage: `linear-gradient(${flowVars.flow}, ${flowVars.flow})`,
    backgroundSize: `50% ${BAR}`,
    backgroundPosition: "center",
    backgroundRepeat: "no-repeat",
  },
  tabJoinedSide: { backgroundSize: `${BAR} 50%` },
  tabHover: {
    scale: 1.25,
    boxShadow: `inset 0 0 0 ${size.hairline} ${flowVars.flow}, 0 0 ${space["2"]} color-mix(in oklab, ${flowVars.flow} 40%, transparent)`,
  },
  // The flow's tone and the ground the notch bites out of, for each canvas.
  flowReference: {
    [flowVars.flow]: `color-mix(in oklab, color-mix(in oklab, ${colors.info} 60%, ${colors.mutedForeground}) 65%, transparent)`,
    [flowVars.ring]: `color-mix(in oklab, ${colors.foreground} 22%, transparent)`,
    [flowVars.ground]: colors.muted,
  },
  flowInk: {
    [flowVars.flow]: `color-mix(in oklab, color-mix(in oklab, ${colors.mintDeep} 70%, ${colors.mutedForeground}) 70%, transparent)`,
    [flowVars.ring]: `color-mix(in oklab, ${colors.foreground} 22%, transparent)`,
    [flowVars.ground]: colors.background,
  },
  // ---- The snapping demo ----
  stage: {
    position: "relative",
    width: "100%",
    maxWidth: STAGE_WIDTH,
    height: STAGE_HEIGHT,
    overflow: "hidden",
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: flowVars.ground,
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
    touchAction: "none",
    userSelect: "none",
  },
  mini: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: WIDTH,
    height: HEIGHT,
    paddingInline: space["4"],
    // Concentric: the tile (lg) stands space-4 in.
    borderRadius: `calc(${radius.lg} + ${space["4"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.md,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    transitionProperty: "top, left, box-shadow, opacity",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  // Carried: it follows the pointer at once, raised.
  carry: {
    zIndex: 4,
    cursor: "grabbing",
    boxShadow: shadow.lg,
    transitionProperty: "box-shadow",
  },
  // Over a line: its centre locks to the column's axis with the spring; up and down it still
  // follows the pointer.
  locked: { transitionProperty: "left, box-shadow" },
  grab: { cursor: "grab" },
  // The room the line opens for it: a dashed outline of a card, in the flow's tone.
  slot: {
    position: "absolute",
    zIndex: 0,
    boxSizing: "border-box",
    width: WIDTH,
    height: HEIGHT,
    borderRadius: `calc(${radius.lg} + ${space["4"]})`,
    cornerShape: radius.shape,
    borderWidth: size.lineStrong,
    borderStyle: "dashed",
    borderColor: flowVars.flow,
    backgroundColor: `color-mix(in oklab, ${flowVars.flow} 6%, transparent)`,
  },
  miniTile: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    // The mark's tile, at Avatar's (and BrandIcon's) default size.
    width: size.avatarDefault,
    height: size.avatarDefault,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
  },
  // The lines: always under the cards, never over one.
  svg: {
    position: "absolute",
    inset: 0,
    zIndex: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  line: {
    fill: "none",
    stroke: flowVars.flow,
    strokeWidth: size.lineStrong,
    strokeLinecap: "round",
    transitionProperty: "d, stroke-width",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },

  handle: {
    position: "absolute",
    zIndex: 4,
    width: size.controlXs,
    height: size.controlXs,
    transform: "translate(-50%, -50%)",
    cursor: "crosshair",
    pointerEvents: "auto",
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
  },
});

/** How an end stands: on a card that is hovered, or being snapped to. */
interface EndState {
  end: End;
  across: boolean;
  lit: boolean;
  snap: boolean;
}

/** A port's look, for each style, by side and state. */
const looks: Record<
  ConnectorStyle,
  (state: EndState) => stylex.StyleXStyles[]
> = {
  port: ({ end, lit, snap }) => [
    styles.port,
    end.dark && styles.portInk,
    end.joined && styles.portJoined,
    lit && styles.portHover,
    snap && styles.portSnap,
  ],
  notch: ({ end, lit, snap }) => [
    styles.notch,
    end.dark && styles.notchInk,
    styles[end.side],
    (lit || snap) && styles.notchHover,
  ],
  flush: ({ across, lit, snap }) => [
    styles.flush,
    across && styles.flushSide,
    (lit || snap) && styles.flushHover,
  ],
  tab: ({ end, across, lit, snap }) => [
    styles.tab,
    across && styles.tabSide,
    end.dark && styles.tabInk,
    end.joined && styles.tabJoined,
    end.joined && across && styles.tabJoinedSide,
    (lit || snap) && styles.tabHover,
  ],
};

/** A port's look by style, side and state. */
const endLook = (kind: ConnectorStyle, end: End, lit: boolean, snap: boolean) =>
  looks[kind]({
    end,
    across: end.side === "left" || end.side === "right",
    lit,
    snap,
  });

const place = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
});

/** The ends drawn on the cards' edges, over the lines. */
export const Ends = ({
  ends,
  kind,
  hovered,
  snapping = null,
}: {
  ends: End[];
  kind: ConnectorStyle;
  hovered: string | null;
  snapping?: string | null;
}) =>
  ends.map((end) => (
    <span
      data-port={end.id}
      data-port-side={end.side}
      data-port-step={end.step}
      data-x={end.x}
      data-y={end.y}
      key={end.id}
      {...stylex.props(
        styles.end,
        place.at(end.x, end.y),
        ...endLook(kind, end, hovered === end.step, snapping === end.id)
      )}
    />
  ));

/** The flow's tone and the ground, for a canvas of `ground`. */
export const flowOf = (ground: Ground) =>
  ground === "ink" ? styles.flowInk : styles.flowReference;

/** The line's own look under a connector style: ${size.lineStrong}, round where it ends flush. */
export const lineStyle = styles.line;

/** A vertical S from one point down to another. */
const down = (
  [x1, y1]: [number, number],
  [x2, y2]: [number, number]
): string => {
  const pull = Math.max(24, Math.abs(y2 - y1) / 2);
  return `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(y1 + pull)} ${String(x2)} ${String(y2 - pull)} ${String(x2)} ${String(y2)}`;
};

/** How the demo stands: at rest, a line drawn, near a port, joined, a step carried, put in. */
export type SnapPhase =
  | "rest"
  | "hover"
  | "drag"
  | "snapping"
  | "connected"
  | "carry"
  | "over"
  | "inserted";

/** Whether `value` names a phase the board can open on. */
export const isSnapPhase = (value: unknown): value is SnapPhase =>
  [
    "rest",
    "hover",
    "drag",
    "snapping",
    "connected",
    "carry",
    "over",
    "inserted",
  ].some((each) => each === value);

const PULL = 24;
const LEFT = 40;
const MIDDLE = LEFT + WIDTH / 2;

/** Where the demo's cards stand in a phase: the line opens for a carried step, the card below
 * easing down to make its room. */
const layoutOf = (phase: SnapPhase) => {
  const open = phase === "over" || phase === "inserted";
  return { a: 48, b: open ? 288 : 248, slot: 168 };
};

/** How far each stub reaches from its port while the line stands open. */
const STUB = 16;

type Point = [number, number];

/** A pointer's place inside the stage. */
const inStage = (stage: Element, x: number, y: number): Point => {
  const box = stage.getBoundingClientRect();
  return [x - box.left, y - box.top];
};

/** Whether two points are within the pull of each other. */
const near = (a: Point, b: Point) =>
  Math.hypot(a[0] - b[0], a[1] - b[1]) <= PULL;

/** Whether a carried step's centre is within the magnet of the line between `out` and `into`. */
const overLine = (at: Point, out: Point, into: Point) =>
  Math.abs(at[0] - MIDDLE) <= PULL * 2 && at[1] > out[1] && at[1] < into[1];

/** An end of the demo's cards. */
const endAt = (
  id: string,
  step: string,
  [x, y]: Point,
  side: Side,
  joined: boolean
): End => ({
  id,
  x,
  y,
  side,
  step,
  dark: false,
  joined,
});

/** The ends the demo shows in a phase. */
const endsOf = (
  phase: SnapPhase,
  out: Point,
  into: Point,
  slot: number
): End[] => {
  const joined = ["connected", "carry", "over", "inserted"].includes(phase);
  const ends = [
    endAt("a-out", "a", out, "bottom", joined),
    endAt("b-in", "b", into, "top", joined),
  ];
  if (phase === "inserted") {
    ends.push(
      endAt("c-in", "c", [MIDDLE, slot], "top", true),
      endAt("c-out", "c", [MIDDLE, slot + HEIGHT], "bottom", true)
    );
  }
  return ends;
};

/** The lines the demo draws in a phase: none, the one being drawn, the line opened into two
 * stubs round the slot, or two lines round the new step. */
const pathsOf = (
  phase: SnapPhase,
  out: Point,
  into: Point,
  pointer: Point,
  slot: number
): string[] => {
  if (phase === "inserted") {
    return [down(out, [MIDDLE, slot]), down([MIDDLE, slot + HEIGHT], into)];
  }
  if (phase === "over") {
    return [
      `M ${String(out[0])} ${String(out[1])} L ${String(out[0])} ${String(out[1] + STUB)}`,
      `M ${String(into[0])} ${String(into[1] - STUB)} L ${String(into[0])} ${String(into[1])}`,
    ];
  }
  if (phase === "rest" || phase === "hover") {
    return [];
  }
  return [down(out, phase === "drag" ? pointer : into)];
};

/** What letting go does in each phase. */
const releaseTo: Partial<Record<SnapPhase, SnapPhase>> = {
  drag: "rest",
  snapping: "connected",
  carry: "connected",
  over: "inserted",
};

/** A small card of the demo. */
const Mini = ({ app, words }: { app: App; words: string }) => (
  <>
    <span {...stylex.props(styles.miniTile)}>
      <AppMark app={app} size="md" />
    </span>
    {words}
  </>
);

const HOME: Point = [LEFT, 392];

/** Where the carried step starts when the demo opens in `phase`. */
const startOf = (phase: SnapPhase): Point => {
  if (phase === "carry") {
    return [LEFT + 90, 150];
  }
  return phase === "over" ? [LEFT, 176] : HOME;
};

/** Where the carried step stands: in its slot, on the axis following the pointer down, or free. */
const placeOf = (phase: SnapPhase, carried: Point, slot: number) => {
  if (phase === "inserted") {
    return place.at(LEFT, slot);
  }
  return phase === "over"
    ? place.at(LEFT, carried[1])
    : place.at(carried[0], carried[1]);
};

/** The snapping demo: draw a line from one card to the next, then drop a step onto it. */
export const SnapDemo = ({
  ground,
  kind,
  start = "rest",
}: {
  ground: Ground;
  kind: ConnectorStyle;
  start?: SnapPhase;
}) => {
  const { t } = useLingui();
  const [phase, setPhase] = useState<SnapPhase>(start);
  const [pointer, setPointer] = useState<Point>([MIDDLE + 70, 190]);
  const [carried, setCarried] = useState<Point>(startOf(start));
  const spot = layoutOf(phase);
  const out: Point = [MIDDLE, spot.a + HEIGHT];
  const into: Point = [MIDDLE, spot.b];
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const at = inStage(event.currentTarget, event.clientX, event.clientY);
    if (phase === "drag" || phase === "snapping") {
      setPointer(at);
      setPhase(near(at, into) ? "snapping" : "drag");
    }
    if (phase === "carry" || phase === "over") {
      setCarried([at[0] - WIDTH / 2, at[1] - HEIGHT / 2]);
      setPhase(overLine(at, out, into) ? "over" : "carry");
    }
  };
  const release = () => {
    setPhase(releaseTo[phase] ?? phase);
  };
  const carrying = phase === "carry" || phase === "over";
  return (
    <div {...stylex.props(styles.bar)}>
      <div
        data-phase={phase}
        data-snap-stage={kind}
        onPointerLeave={release}
        onPointerMove={move}
        onPointerUp={release}
        {...stylex.props(styles.stage, flowOf(ground))}
      >
        <svg aria-hidden="true" {...stylex.props(styles.svg)}>
          {pathsOf(phase, out, into, pointer, spot.slot).map((d) => (
            <path d={d} key={d.slice(0, 24)} {...stylex.props(styles.line)} />
          ))}
        </svg>
        {phase === "over" ? (
          <span
            aria-hidden="true"
            data-snap-slot=""
            {...stylex.props(styles.slot, place.at(LEFT, spot.slot))}
          />
        ) : null}
        <div
          data-mini="a"
          {...stylex.props(styles.mini, place.at(LEFT, spot.a))}
        >
          <Mini
            app={{ name: "Gmail", logo: GmailLogo }}
            words={t`When an invoice arrives`}
          />
        </div>
        <div
          data-mini="b"
          {...stylex.props(styles.mini, place.at(LEFT, spot.b))}
        >
          <Mini app={apps.exact} words={t`Look the supplier up in Exact`} />
        </div>
        <div
          data-mini="c"
          data-snap-palette=""
          onPointerDown={(event) => {
            event.currentTarget.parentElement?.setPointerCapture(
              event.pointerId
            );
            if (phase === "connected") {
              setPhase("carry");
            }
          }}
          {...stylex.props(
            styles.mini,
            phase === "connected" && styles.grab,
            carrying && styles.carry,
            phase === "over" && styles.locked,
            placeOf(phase, carried, spot.slot)
          )}
        >
          <Mini
            app={{ name: "Shopify", logo: ShopifyLogo }}
            words={t`Read the order`}
          />
        </div>
        <Ends
          ends={endsOf(phase, out, into, spot.slot)}
          hovered={phase === "hover" ? "a" : null}
          kind={kind}
          snapping={phase === "snapping" ? "b-in" : null}
        />
        {phase === "rest" || phase === "hover" ? (
          <span
            aria-hidden="true"
            data-snap-handle=""
            onPointerDown={(event) => {
              const stage = event.currentTarget.parentElement;
              if (stage === null) {
                return;
              }
              stage.setPointerCapture(event.pointerId);
              setPointer(inStage(stage, event.clientX, event.clientY));
              setPhase("drag");
            }}
            onPointerEnter={() => {
              setPhase("hover");
            }}
            onPointerLeave={() => {
              if (phase === "hover") {
                setPhase("rest");
              }
            }}
            {...stylex.props(styles.handle, place.at(out[0], out[1]))}
          />
        ) : null}
      </div>
      <div>
        <Text color="muted" size="sm">
          {t`Draw a line from the first card's port to the next card. Then drop Read the order onto the line.`}
        </Text>
        <Button
          onClick={() => {
            setPhase("rest");
            setCarried(HOME);
          }}
          size="sm"
          variant="outline"
        >
          {t`Start over`}
        </Button>
      </div>
    </div>
  );
};
