import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import {
  drawnShare,
  orbAt,
  orbSize,
  sketchBox,
  sketchMiddle,
  sketchMs,
  sketchStrokes,
  strokeAt,
  strokeInk,
} from "./app-sketch.ts";
import type { Point } from "./app-sketch.ts";

// The New app canvas: the Orb appears on an empty sheet and sketches an App
// by hand, stroke by stroke (app-sketch.ts), leading the pen, then rests
// beside the finished sketch, alive as it always is. The play runs once a
// tab, when the canvas comes into view, on animation frames that stop when
// it is done; a return visit and reduced motion show the finished sketch
// and the Orb at rest at once. Decorative: what to do is said in words
// below it.

const visit = "grasp.apps.new.sketch";

const seen = () => {
  try {
    return sessionStorage.getItem(visit) !== null;
  } catch {
    return false;
  }
};

/** Every stroke's ink, finished. */
const finished = sketchStrokes.map((stroke) => strokeInk(stroke));

const appear = stylex.keyframes({
  from: { opacity: 0, scale: "0.6" },
  to: { opacity: 1, scale: "1" },
});

const styles = stylex.create({
  canvas: {
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    gap: space[4],
    paddingInline: space[6],
    textAlign: "center",
    flexGrow: 1,
    width: "100%",
    height: "100%",
    minHeight: 0,
    overflowY: "auto",
    backgroundColor: colors.muted,

    "::before": {
      content: '""',
      position: "absolute",
      inset: 0,
      zIndex: -1,
      backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${colors.foreground} 11%, transparent) 0.8px, transparent 1.1px)`,
      backgroundSize: "20px 20px",
      backgroundPosition: "center",
      maskImage:
        "radial-gradient(ellipse 75% 70% at 50% 50%, black 35%, transparent 100%)",
    },
  },
  // The sketch's own 500 × 300 box (app-sketch.ts).
  frame: {
    position: "relative",
    width: "100%",
    maxWidth: "35rem",
    flexShrink: 0,
    aspectRatio: "5 / 3",
    pointerEvents: "none",
  },
  drawing: {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "100%",
    overflow: "visible",
  },
  // `orbSize` of the sketch's 500 units; moved by `translate`, in its own widths.
  orb: {
    position: "absolute",
    insetInlineStart: 0,
    insetBlockStart: 0,
    width: "16.4%",
    aspectRatio: "1",
  },
  appearing: {
    animationName: { default: appear, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  fill: { width: "100%", height: "100%" },
  cloud: {
    position: "relative",
    width: "max-content",
    maxWidth: "100%",
    overflowWrap: "anywhere",
    paddingInline: space[4],
    paddingBlock: space[2],
    backgroundColor: colors.foreground,
    color: colors.background,
    borderRadius: radius.full,
    boxShadow: shadow.md,
    fontSize: font.textSm,
    fontWeight: font.weightMedium,
    lineHeight: font.textSmLine,
    "::before": {
      content: '""',
      position: "absolute",
      insetBlockStart: 0,
      insetInline: 0,
      marginInline: "auto",
      width: space[3],
      height: space[3],
      backgroundColor: "inherit",
      transform: "translateY(-40%) rotate(45deg)",
      borderRadius: radius.xs,
    },
  },
});

// The theme's text colour at low strength, and its one accent.
const inks = stylex.create({
  ink: {
    fill: { default: colors.foreground, [media.forcedColors]: "CanvasText" },
    fillOpacity: { default: 0.55, [media.forcedColors]: 1 },
  },
  faint: {
    fill: { default: colors.foreground, [media.forcedColors]: "CanvasText" },
    fillOpacity: { default: 0.3, [media.forcedColors]: 1 },
  },
  accent: {
    fill: { default: colors.mintDeep, [media.forcedColors]: "CanvasText" },
  },
  marker: {
    fill: { default: colors.mintDeep, [media.forcedColors]: "transparent" },
    fillOpacity: 0.32,
  },
});

/** Where the Orb's box goes for its centre at `point`, in its own widths. */
const placeOrb = (box: HTMLElement, point: Point) => {
  // Its Orb is centred at 50% 51% of its box.
  const x = ((point.x - orbSize * 0.5) / orbSize) * 100;
  const y = ((point.y - orbSize * 0.51) / orbSize) * 100;
  box.style.translate = `${x.toFixed(2)}% ${y.toFixed(2)}%`;
};

/** A point of the sketch where it is on the screen, for the Orb's gaze. */
const onScreen = (drawing: SVGSVGElement, point: Point) => {
  const box = drawing.getBoundingClientRect();
  return {
    x: box.left + (point.x / sketchBox.width) * box.width,
    y: box.top + (point.y / sketchBox.height) * box.height,
  };
};

const middleOf = (index: number): Point => {
  const points = sketchStrokes[index]?.points ?? [];
  return points[Math.floor(points.length / 2)] ?? sketchMiddle;
};

type Phase = "waiting" | "playing" | "done";

const AppSketch = () => {
  const reduced = useReducedMotion();
  const drawing = useRef<SVGSVGElement>(null);
  const orb = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>(() =>
    reduced || seen() || typeof IntersectionObserver === "undefined"
      ? "done"
      : "waiting"
  );
  const [look, setLook] = useState<{ x: number; y: number }>();
  // Switching to reduced motion mid-play finishes the sketch at once.
  if (reduced && phase !== "done") {
    setPhase("done");
  }

  useEffect(() => {
    const element = drawing.current;
    if (element === null || phase !== "waiting") {
      return nothing;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === true) {
        observer.disconnect();
        setPhase("playing");
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [phase]);

  // The Orb stands where the play is before it is painted.
  useLayoutEffect(() => {
    const box = orb.current;
    if (box !== null) {
      placeOrb(box, orbAt(phase === "done" ? sketchMs : 0));
    }
  }, [phase]);

  useEffect(() => {
    const element = drawing.current;
    const box = orb.current;
    if (element === null) {
      return nothing;
    }
    if (phase === "done") {
      setLook(onScreen(element, sketchMiddle));
      return nothing;
    }
    if (phase !== "playing" || box === null) {
      return nothing;
    }
    try {
      sessionStorage.setItem(visit, "1");
    } catch {
      // Storage can be blocked: this mounted canvas still plays only once.
    }
    const paths = [...element.querySelectorAll("path")];
    // Every path starts empty, as nothing of it is drawn.
    const drawn = sketchStrokes.map(() => 0);
    let elapsed = 0;
    let last: number | undefined;
    let looking = -2;
    let frame = 0;
    const step = (now: number) => {
      // Time in a hidden tab doesn't count: a frame moves the play on 64 ms at most.
      elapsed += last === undefined ? 0 : Math.min(64, now - last);
      last = now;
      // Where the Orb looks is read off the layout before this frame writes to it.
      const at = strokeAt(elapsed);
      const glance =
        at === looking
          ? undefined
          : onScreen(element, at < 0 ? sketchMiddle : middleOf(at));
      for (const [index, stroke] of sketchStrokes.entries()) {
        const share = drawnShare(stroke, elapsed);
        if (share !== drawn[index]) {
          drawn[index] = share;
          paths[index]?.setAttribute("d", strokeInk(stroke, share));
        }
      }
      placeOrb(box, orbAt(elapsed));
      if (glance !== undefined) {
        looking = at;
        setLook(glance);
      }
      if (elapsed >= sketchMs) {
        setPhase("done");
        return;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [phase]);

  return (
    <div
      aria-hidden="true"
      data-slot="app-sketch"
      {...stylex.props(styles.frame)}
    >
      <svg
        ref={drawing}
        viewBox={`0 0 ${sketchBox.width} ${sketchBox.height}`}
        {...stylex.props(styles.drawing)}
      >
        {sketchStrokes.map((stroke, index) => (
          <path
            // The strokes never change order.
            key={index}
            d={phase === "done" ? finished[index] : ""}
            {...stylex.props(inks[stroke.ink])}
          />
        ))}
      </svg>
      {phase === "waiting" ? null : (
        <div
          ref={orb}
          {...stylex.props(styles.orb, phase === "playing" && styles.appearing)}
        >
          <AgentOrb
            live
            palette="evergreen"
            lookAt={look}
            style={styles.fill}
          />
        </div>
      )}
    </div>
  );
};

export const AppBlueprintCanvas = ({
  children,
  hint,
}: {
  children: ReactNode;
  hint: string | undefined;
}) => (
  <div {...stylex.props(styles.canvas)}>
    <AppSketch />
    {hint === undefined ? null : (
      <span {...stylex.props(styles.cloud)}>{hint}</span>
    )}
    {children}
  </div>
);
