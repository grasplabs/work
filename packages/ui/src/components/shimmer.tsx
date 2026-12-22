// Shimmer: a line of text with a narrow band of light passing across its letters while the work it
// names is running ("Loading the report", "Thinking"). It says "working" without a spinner and lives
// exactly as long as the work: with `active` off it is plain muted words.
//
//   <Shimmer>Loading the report</Shimmer>
//   <Shimmer active={false}>Loaded in 12 seconds</Shimmer>
//
// The words are in the page once, muted; over them lies the same words in the light, seen only
// through a soft-edged window that moves across. Only the window's transform is animated (and the
// words inside it the other way, so they stand still), so the sweep stays off the main thread. The
// band grows with the line, and one pass takes 1.9s. It rests while off screen.
// Reduced motion: no sweep, the words muted. Forced colours: plain words. Right to left: the band
// runs the other way. A screen reader reads the words once: the light's copy is hidden from it.
// StyleX has no utility classes, and the
// light needs the words' copy, so it is this one component, which TraceLine uses too.
"use client";

import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { colors, media } from "../lib/tokens.stylex";
import type { LayoutStyle } from "../lib/utils";
import { shimmerVars as v } from "./shimmer.stylex";

/** Every prop a Shimmer takes. */
export interface ShimmerProps {
  /** The words. */
  children: string;
  /**
   * The work is running: the light crosses the words. Turn it off the moment the work ends.
   * @default true
   */
  active?: boolean;
  /**
   * The words go on to a next line where there is no room, as any text does, and the light passes
   * over each line. With `wrap={false}` it is one line, cut with an ellipsis (its whole words stay
   * within reach as its title): only where a place has room for one line and no more.
   * @default true
   */
  wrap?: boolean;
  /** Layout only: margins and alignment. */
  style?: LayoutStyle;
}

// The window is as wide as the line, and its band is in its middle: half a line and half a band
// back, the band is just before the words; as far on, just after them.
const reach = `calc((50% + ${v.band} / 2) * var(--shimmer-way))`;
const back = `calc((-50% - ${v.band} / 2) * var(--shimmer-way))`;
const cross = stylex.keyframes({
  "0%": { transform: `translateX(${back})` },
  "100%": { transform: `translateX(${reach})` },
});
// The words inside go the other way by as much, so they stay where the words under them are.
const stay = stylex.keyframes({
  "0%": { transform: `translateX(${reach})` },
  "100%": { transform: `translateX(${back})` },
});

const styles = stylex.create({
  line: {
    position: "relative",
    display: "inline-block",
    maxWidth: "100%",
    overflow: "clip",
    color: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
    fontVariantNumeric: "tabular-nums",
    "--shimmer-way": { default: "1", ":dir(rtl)": "-1" },
  },
  // New words take the old ones' place in one frame, never passing through empty: a fade from
  // nothing made a line that changes step by step blink between its words.
  // As wide as the line and no wider: words too long for their room are cut here, with an ellipsis.
  words: {
    display: "block",
    overflow: "clip",
    textOverflow: "ellipsis",
  },
  window: {
    position: "absolute",
    inset: 0,
    display: {
      default: "block",
      [media.reducedMotion]: "none",
      [media.forcedColors]: "none",
    },
    overflow: "clip",
    pointerEvents: "none",
    // The light's copy of the words is never selected or copied with them.
    userSelect: "none",
    // A soft-edged band in the middle of the window: no line where the light starts.
    maskImage:
      "linear-gradient(90deg, transparent 0%, black 40%, black 60%, transparent 100%)",
    maskSize: `${v.band} 100%`,
    maskRepeat: "no-repeat",
    maskPosition: "center",
    // No sweep with reduced motion or in forced colours: no animation at all, not a hidden one.
    animationName: {
      default: cross,
      [media.reducedMotion]: "none",
      [media.forcedColors]: "none",
    },
    animationDuration: v.pass,
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    animationPlayState: v.play,
    willChange: "transform",
  },
  lit: {
    display: "block",
    color: colors.foreground,
    // Cut where the words under it are cut.
    overflow: "clip",
    textOverflow: "ellipsis",
    animationName: {
      default: stay,
      [media.reducedMotion]: "none",
      [media.forcedColors]: "none",
    },
    animationDuration: v.pass,
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    animationPlayState: v.play,
    willChange: "transform",
  },
  // While it works the words are light and the band full ink, so the sweep is plain to see: each
  // as light as it goes and still reads at 4.5:1 on every ground of every theme.
  running: {
    color: {
      default: `light-dark(color-mix(in oklab, ${colors.foreground} 65%, transparent), color-mix(in oklab, ${colors.foreground} 55%, transparent))`,
      [media.reducedMotion]: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
  },
  paused: { [v.play]: "paused" },
  // One line and no more: cut with an ellipsis.
  oneLine: { whiteSpace: "nowrap" },
});

const sizes = stylex.create({
  of: (band: string, pass: string) => ({ [v.band]: band, [v.pass]: pass }),
});

/** One pass of the band across the words. */
const PASS = "1900ms";

/** The band with its soft shoulders, in characters: most of the line, never a sliver of it. */
const bandOf = (length: number) =>
  Math.min(Math.max(Math.round(length * 0.8), 8), 24);

/** Whether the line is on screen: the light rests while it is not. */
const useSeen = () => {
  const line = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(true);
  useEffect(() => {
    const element = line.current;
    const watcher = new IntersectionObserver((entries) => {
      setSeen(entries.at(-1)?.isIntersecting ?? true);
    });
    if (element !== null) {
      watcher.observe(element);
    }
    return () => {
      watcher.disconnect();
    };
  }, []);
  return { line, seen };
};

/** A line of text, the light crossing it while the work it names runs. */
export const Shimmer = ({
  children,
  active = true,
  wrap = true,
  style,
}: ShimmerProps) => {
  const { line, seen } = useSeen();
  return (
    <span
      ref={line}
      data-slot="shimmer"
      data-active={active || undefined}
      // A line that may be cut short keeps its whole words within reach.
      title={wrap ? undefined : children}
      {...stylex.props(
        styles.line,
        active && styles.running,
        sizes.of(`${bandOf(children.length)}ch`, PASS),
        !seen && styles.paused,
        !wrap && styles.oneLine,
        style
      )}
    >
      <span {...stylex.props(styles.words)}>{children}</span>
      {active && (
        <span aria-hidden="true" {...stylex.props(styles.window)}>
          <span {...stylex.props(styles.lit)}>{children}</span>
        </span>
      )}
    </span>
  );
};
