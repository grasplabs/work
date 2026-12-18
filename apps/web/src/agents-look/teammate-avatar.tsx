import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import {
  colors,
  duration,
  media,
  radius,
  size,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { hueStyles } from "./character-hues.ts";
import { hueVars } from "./character.stylex.ts";
import type { Look, Mood, Person, Shape } from "./teammates.ts";

// A teammate, as it is seen everywhere: one silhouette, one colour, and two
// eyes that show what it is doing. Drawn in one 100 by 100 box, in CSS alone,
// so a page full of them costs nothing. It is decoration: the words beside
// it always say its name and what it does. Under reduced motion its eyes
// still change, and nothing moves; in forced colours it is an outline.

/** Each silhouette, and where between its edges the eyes sit best. */
const silhouettes: Record<Shape, { path: string; eyes: [number, number] }> = {
  orb: {
    path: "M50 5A45 45 0 1 1 50 95A45 45 0 1 1 50 5Z",
    eyes: [50, 46],
  },
  oval: {
    path: "M54 16C78 16 96 31 95 53C94 73 75 85 48 85C22 85 5 72 5 51C5 30 28 16 54 16Z",
    eyes: [51, 47],
  },
  squircle: {
    path: "M50 7C84 7 93 16 93 50C93 84 84 93 50 93C16 93 7 84 7 50C7 16 16 7 50 7Z",
    eyes: [50, 46],
  },
  pill: {
    path: "M30 22H70A28 28 0 0 1 70 78H30A28 28 0 0 1 30 22Z",
    eyes: [50, 48],
  },
  triangle: {
    path: "M50 9C57.5 9 62.5 13 66.5 20L92 66.5C100 81 91.5 91 77 91H23C8.5 91 0 81 8 66.5L33.5 20C37.5 13 42.5 9 50 9Z",
    eyes: [50, 60],
  },
  hex: {
    path: "M38 10.9Q50 4 62 10.9L77.9 20.1Q89.8 27 89.8 40.8V59.2Q89.8 73 77.9 79.9L62 89.1Q50 96 38 89.1L22.1 79.9Q10.2 73 10.2 59.2V40.8Q10.2 27 22.1 20.1Z",
    eyes: [50, 47],
  },
  cloud: {
    path: "M35.6 79A20 20 0 1 1 16.9 43.7A18 18 0 0 1 38.2 20.5A22 22 0 0 1 79 32.3A18 18 0 0 1 91.1 59.9A18.5 18.5 0 0 1 62.5 81.5A17 17 0 0 1 35.6 79Z",
    eyes: [51, 53],
  },
  drop: {
    path: "M50 4C54 4 57 7 60 11.5C71 27 87 41 87 60A37 37 0 0 1 13 60C13 41 29 27 40 11.5C43 7 46 4 50 4Z",
    eyes: [50, 60],
  },
};

const blink = stylex.keyframes({
  "0%, 94%, 100%": { transform: "none" },
  "97%": { transform: "scaleY(0.08)" },
});

/** Along the line it reads, and back to the next. */
const read = stylex.keyframes({
  "0%, 100%": { transform: "translate(-5px, 4px)" },
  "45%": { transform: "translate(6px, 4px)" },
  "55%": { transform: "translate(6px, 6px)" },
});

const breathe = stylex.keyframes({
  "0%, 100%": { transform: "none" },
  "50%": { transform: "scale(1.025, 0.97)" },
});

const hop = stylex.keyframes({
  "0%": { transform: "none" },
  "35%": { transform: "translateY(-9px) scale(0.97, 1.04)" },
  "70%": { transform: "translateY(0) scale(1.04, 0.96)" },
  "100%": { transform: "none" },
});

/** Pressed into its new shape or colour, and out again. */
const pop = stylex.keyframes({
  "0%": { transform: "scale(0.9, 0.86)" },
  "55%": { transform: "scale(1.035, 1.05)" },
  "100%": { transform: "none" },
});

const styles = stylex.create({
  root: {
    position: "relative",
    display: "inline-flex",
    flexShrink: 0,
    userSelect: "none",
  },
  svg: { display: "block", width: "100%", height: "100%", overflow: "visible" },
  whole: {
    transformBox: "fill-box",
    transformOrigin: "50% 100%",
  },
  asleep: {
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: "4.2s",
    animationTimingFunction: duration.easeInOut,
    animationIterationCount: "infinite",
  },
  glad: {
    animationName: { default: hop, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    animationIterationCount: 2,
  },
  popped: {
    animationName: { default: pop, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  body: {
    stroke: { default: "none", [media.forcedColors]: "CanvasText" },
    strokeWidth: 4,
  },
  lit: { stopColor: { default: hueVars.lit, [media.forcedColors]: "Canvas" } },
  deep: {
    stopColor: { default: hueVars.body, [media.forcedColors]: "Canvas" },
  },
  /** Where it looks: the whole pair moves, a beat behind what it follows. */
  gaze: {
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  ahead: { transform: "translate(1.5px, 0)" },
  up: { transform: "translate(3px, -4px)" },
  toward: (x: number, y: number) => ({
    transform: `translate(${x * 9}px, ${y * 8}px)`,
  }),
  reading: {
    animationName: { default: read, [media.reducedMotion]: "none" },
    animationDuration: "1.7s",
    animationTimingFunction: duration.easeInOut,
    animationIterationCount: "infinite",
  },
  eye: {
    fill: {
      default: "oklch(0.995 0.004 90)",
      [media.forcedColors]: "CanvasText",
    },
    transformBox: "fill-box",
    transformOrigin: "50% 50%",
  },
  blinking: {
    animationName: { default: blink, [media.reducedMotion]: "none" },
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  lid: {
    fill: "none",
    stroke: {
      default: "oklch(0.995 0.004 90)",
      [media.forcedColors]: "CanvasText",
    },
    strokeWidth: 5,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  // On the lower end corner, ringed in the ground so it stands clear of the body.
  owner: {
    position: "absolute",
    insetInlineEnd: "-4%",
    insetBlockEnd: "-2%",
    display: "flex",
    padding: size.ringOffsetMark,
    borderRadius: radius.circle,
    backgroundColor: colors.card,
  },
});

const sizes = stylex.create({
  xs: { width: "1.25rem", height: "1.25rem" },
  sm: { width: "1.75rem", height: "1.75rem" },
  pick: { width: "2rem", height: "2rem" },
  md: { width: "2.5rem", height: "2.5rem" },
  lg: { width: "3.5rem", height: "3.5rem" },
  xl: { width: "6rem", height: "6rem" },
  hero: { width: "11rem", height: "11rem" },
});

/** No two kinds blink as one. */
const paces = stylex.create({
  orb: { animationDuration: "5.2s", animationDelay: "-1.1s" },
  oval: { animationDuration: "6.1s", animationDelay: "-3.4s" },
  squircle: { animationDuration: "4.7s", animationDelay: "-2.3s" },
  pill: { animationDuration: "5.6s", animationDelay: "-4.2s" },
  triangle: { animationDuration: "6.4s", animationDelay: "-0.6s" },
  hex: { animationDuration: "5s", animationDelay: "-3.9s" },
  cloud: { animationDuration: "5.9s", animationDelay: "-5s" },
  drop: { animationDuration: "4.9s", animationDelay: "-1.7s" },
});

/** A mood, and the moment between asleep and awake that only shows before a new one wakes. */
export type Face = Mood | "stirring";

/** How tall each eye stands, in an open face. */
const open: Partial<Record<Face, number>> = {
  watching: 20,
  working: 16,
  needs_yes: 25,
  stirring: 7,
};

/** Both lids of a closed face, from the middle of the pair: at rest, or glad. */
const lids: Partial<Record<Face, string>> = {
  paused: "M-16 0Q-10.5 5 -5 0M5 0Q10.5 5 16 0",
  happy: "M-16 4Q-10.5 -7 -5 4M5 4Q10.5 -7 16 4",
};

const Eyes = ({ face, shape }: { face: Face; shape: Shape }) => {
  const lid = lids[face];
  if (lid !== undefined) {
    return <path d={lid} {...stylex.props(styles.lid)} />;
  }
  const tall = open[face] ?? 20;
  const wide = face === "needs_yes" ? 10.5 : 9.5;
  return [-11, 11].map((at) => (
    <rect
      height={tall}
      key={at}
      rx={Math.min(wide, tall) / 2}
      width={wide}
      x={at - wide / 2}
      y={-tall / 2}
      {...stylex.props(
        styles.eye,
        face === "watching" && styles.blinking,
        face === "watching" && paces[shape]
      )}
    />
  ));
};

export const TeammateAvatar = ({
  look: { shape, hue },
  mood = "watching",
  size: scale = "md",
  owner,
  toward,
  pops = false,
}: {
  look: Look;
  mood?: Face;
  size?: keyof typeof sizes;
  /** The person it works for, small on its corner: where whose it is matters. */
  owner?: Person | undefined;
  /** Where it looks, from -1 to 1 each way: the pointer, on a large one. */
  toward?: { x: number; y: number } | undefined;
  /** It jumps into place each time its look changes. */
  pops?: boolean;
}) => {
  const light = useId();
  const { path, eyes } = silhouettes[shape];
  return (
    <span
      data-hue={hue}
      data-mood={mood}
      data-shape={shape}
      data-slot="teammate-avatar"
      {...stylex.props(styles.root, sizes[scale], hueStyles[hue])}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 100 100"
        {...stylex.props(styles.svg)}
      >
        <defs>
          <linearGradient id={light} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" {...stylex.props(styles.lit)} />
            <stop offset="0.85" {...stylex.props(styles.deep)} />
          </linearGradient>
        </defs>
        <g
          key={pops ? `${shape}-${hue}` : mood}
          {...stylex.props(
            styles.whole,
            pops && styles.popped,
            mood === "paused" && styles.asleep,
            mood === "happy" && styles.glad
          )}
        >
          <path
            d={path}
            fill={`url(#${light})`}
            {...stylex.props(styles.body)}
          />
          <g transform={`translate(${eyes[0]} ${eyes[1]})`}>
            <g
              {...stylex.props(
                styles.gaze,
                mood === "watching" && styles.ahead,
                mood === "needs_yes" && styles.up,
                toward !== undefined && styles.toward(toward.x, toward.y)
              )}
            >
              <g {...stylex.props(mood === "working" && styles.reading)}>
                <Eyes face={mood} shape={shape} />
              </g>
            </g>
          </g>
        </g>
      </svg>
      {owner === undefined ? null : (
        <span {...stylex.props(styles.owner)}>
          <Avatar
            decorative
            name={owner.name}
            size={scale === "xl" || scale === "hero" ? "sm" : "2xs"}
          >
            <AvatarFallback />
          </Avatar>
        </span>
      )}
    </span>
  );
};
