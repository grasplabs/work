import { bodyOf, silver } from "@grasp-os/souls/design";
import type {
  Doing,
  Entrance,
  Figure,
  Ground,
  SoulDesign,
} from "@grasp-os/souls/draw";
import type { Place } from "@grasp-os/souls/loop";
import { duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { onResolvedThemeChange } from "../frame/theme.ts";
import { loadDrawing, usePlain } from "./drawing.ts";
import type { Drawing } from "./drawing.ts";
import { liveIn } from "./life.ts";
import type { Life } from "./life.ts";
import { PlainHead } from "./plain-head.tsx";
import { useSeed } from "./soul-head.tsx";
import { usePointed } from "./use-pointed.ts";
import { useWaves } from "./use-waves.ts";

// A Soul's whole figure, alive where it is what the page is about: it
// breathes, looks to the pointer, and now and then waves to who stays with it
// (use-waves.ts). One of many on a page is mostly at rest, and only shows now
// and then that it lives (life.ts). Under reduced motion it always stands
// still. Paused it sleeps: it is one still picture that breathes slowly.

const breathe = stylex.keyframes({
  from: { transform: "scale(1)" },
  to: { transform: "scale(1.006, 1.016)" },
});

const styles = stylex.create({
  box: {
    position: "relative",
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    userSelect: "none",
  },
  // Out of the flow: a picture higher than it is wide, as one is that comes in
  // on a phone, would make its square box as high, and stretch the Soul.
  canvas: {
    position: "absolute",
    width: "100%",
    height: "100%",
  },
  // Until it is drawn, a soft light in its colours is where it will stand.
  glow: (width: string, light: string, deep: string) => ({
    position: "absolute",
    insetBlockStart: "26%",
    insetBlockEnd: "7%",
    width,
    backgroundImage: `linear-gradient(${light}, ${deep})`,
    maskImage: "radial-gradient(closest-side, rgb(0 0 0 / 45%), transparent)",
    transitionProperty: "opacity",
    transitionDuration: duration.open,
    transitionTimingFunction: duration.ease,
  }),
  headGlow: { insetBlockStart: "5%", insetBlockEnd: "5%" },
  gone: { opacity: 0 },
  // From the floor it stands on.
  asleep: {
    transformOrigin: "50% 92.5%",
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDirection: "alternate",
    animationIterationCount: "infinite",
    animationDuration: "3.2s",
    animationTimingFunction: duration.easeInOut,
  },
  plain: { width: "50%" },
});

const sizes = stylex.create({
  card: { width: "11rem", height: "11rem" },
  /** The one a page is about: as large as the window has room for. */
  hero: {
    width: "clamp(13rem, 32vh, 20rem)",
    height: "clamp(13rem, 32vh, 20rem)",
  },
  /** As large as the box it is put in. */
  fill: { width: "100%", height: "100%" },
});

/** How far down its square its face is: of a whole figure, and of a head by itself. */
const FACE = { figure: 0.3, head: 0.5 };
/** How far off the pointer still turns its head, in px. */
const NEAR = 420;

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

/** Its part in a conversation: what it does there now, and how loud it speaks, from 0 to 1, asked every frame. */
export interface Talk {
  doing: Exclude<Doing, "sleeping">;
  loud: () => number;
}

export const SoulFigure = ({
  design,
  asleep = false,
  calm = false,
  chosen = false,
  size,
  talk,
  ground = "page",
  entrance,
  onDrawn,
}: {
  design: SoulDesign;
  /** Paused: it stands there without its colour, its eyes shut. */
  asleep?: boolean;
  /** At rest but for a moment now and then, and it never waves: for one that is not what the page is about. */
  calm?: boolean;
  /** Its look is being chosen: it waves as it comes, and keeps its own colours whatever it feels. */
  chosen?: boolean;
  size: keyof typeof sizes;
  talk?: Talk;
  /** What it stands on: the page, a plate in its colours, or a stage of its own, which it can come in on; on none it is only its head. */
  ground?: Ground;
  /** How it comes in; undefined again, it stands there. */
  entrance?: Entrance;
  /** It is drawn for the first time. */
  onDrawn?: () => Promise<void> | void;
}) => {
  const { soul, colours } = design;
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const standing = useRef<Figure>(null);
  const place = useRef<Place>(null);
  const pointed = usePointed(box);
  const plain = usePlain();
  const reduced = useReducedMotion();
  // Never 0, from which it would do the same thing for ever.
  const seed = 1 + (useSeed() % 11);
  const doing = asleep ? "sleeping" : (talk?.doing ?? "idle");
  /** It moves of itself only for what it is asked. */
  const quiet = asleep || (calm && !pointed);
  const headOnly = ground === "none";
  const face = headOnly ? FACE.head : FACE.figure;
  /** As it is now, for the loop to read. */
  const now = useRef({ asleep, pointed, quiet });

  useEffect(() => {
    now.current = { asleep, pointed, quiet };
    place.current?.wake();
  }, [asleep, pointed, quiet]);
  // Paused it falls asleep, and wakes again, before one's eyes.
  useEffect(() => {
    standing.current?.does(doing, reduced);
    place.current?.wake();
  }, [doing, reduced]);
  useWaves(pointed && !calm, () => {
    if (standing.current !== null && standing.current.act !== "wave") {
      standing.current.wave();
      place.current?.wake();
      return true;
    }
    return false;
  });

  useEffect(() => {
    standing.current?.enter(entrance);
    place.current?.wake();
  }, [entrance]);
  const [drawn, setDrawn] = useState(false);
  const tell = useEffectEvent(() => {
    setDrawn(true);
    if (chosen) {
      standing.current?.wave();
      place.current?.wake();
    }
    void onDrawn?.();
  });
  const mount = useEffectEvent(
    (draw: Drawing, at: HTMLCanvasElement, drawnNow: () => void) =>
      draw.mountFigure(
        at,
        { soul, colours },
        { seed, doing, pure: chosen, ground, onDrawn: drawnNow }
      )
  );
  const loud = useEffectEvent(() => talk?.loud() ?? 0);
  /** Another figure, as the plain head made way for it again, goes on where the one before it was. */
  const takeOver = useEffectEvent((figure: Figure) => {
    if (entrance !== undefined && !reduced) {
      figure.enter(entrance);
    }
  });
  // In another look it turns into that, before one's eyes.
  useEffect(() => {
    standing.current?.become({ soul, colours }, reduced);
    place.current?.wake();
  }, [soul, colours, reduced]);

  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    const start = async () => {
      const drawing = await loadDrawing();
      const at = canvas.current;
      const around = box.current;
      if (gone || drawing === null || at === null || around === null) {
        return;
      }
      const figure = mount(drawing, at, () => {
        tell();
      });
      standing.current = figure;
      takeOver(figure);
      const lookAt = (it: { x: number; y: number }, near: number) => {
        const { left, top, width, height } = around.getBoundingClientRect();
        const x = it.x - (left + width / 2);
        const y = it.y - (top + height * face);
        const far = Math.hypot(x, y);
        figure.look(
          clamp(x / 260),
          clamp(y / 260),
          far < near ? 1 - (far / near) * 0.5 : 0
        );
      };
      let life: Life | undefined;
      const staged = drawing.onStage(
        // Not its canvas: coming in, that is off the stage at times.
        around,
        (seconds, pointer) => {
          const seen = life?.look;
          if (!calm || now.current.pointed) {
            lookAt(pointer, NEAR);
          } else if (seen === undefined) {
            figure.look(0, 0, 0);
          } else {
            lookAt(seen, seen.near);
          }
          figure.speaks(loud());
          figure.step(seconds);
        },
        {
          rests: () => now.current.quiet && figure.settled,
          still: reduced,
        }
      );
      place.current = staged;
      const wake = () => {
        if (!now.current.asleep) {
          staged.wake();
        }
      };
      if (calm && !reduced) {
        life = liveIn(around, {
          stir: () => {
            figure.stir();
            wake();
          },
          wake,
        });
      }
      const stopTheme = onResolvedThemeChange(figure.relight);
      stop = () => {
        stopTheme();
        life?.leave();
        staged.leave();
        figure.stop();
        standing.current = null;
        place.current = null;
      };
    };
    // Back from the plain head, its canvas is a new one.
    if (!plain) {
      void start();
    }
    return () => {
      gone = true;
      stop?.();
    };
  }, [calm, face, reduced, plain]);

  const [, light, , deep] = asleep ? silver : colours;
  return (
    <span
      aria-hidden="true"
      data-slot="soul-figure"
      ref={box}
      {...stylex.props(styles.box, sizes[size], asleep && styles.asleep)}
    >
      {plain ? (
        <span {...stylex.props(styles.plain)}>
          <PlainHead asleep={asleep} colours={colours} />
        </span>
      ) : (
        <>
          <span
            {...stylex.props(
              styles.glow(
                headOnly ? "90%" : `${bodyOf(design).wide * 100}%`,
                light,
                deep
              ),
              headOnly && styles.headGlow,
              drawn && styles.gone
            )}
          />
          <canvas ref={canvas} {...stylex.props(styles.canvas)} />
        </>
      )}
    </span>
  );
};
