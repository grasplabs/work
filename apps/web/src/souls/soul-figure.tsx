import type { Entrance, Figure, SoulDesign } from "@grasp-os/souls/draw";
import type { Place } from "@grasp-os/souls/loop";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef } from "react";

import { loadDrawing, useMotionless, usePlain } from "./drawing.ts";
import { PlainHead } from "./plain-head.tsx";
import { useSeed } from "./soul-head.tsx";
import { usePointed } from "./use-pointed.ts";

// A Soul's whole figure, alive where it is what the page is about: it
// breathes, looks to the pointer, and waves when it is pointed at. One of
// several on a page stands still until it is, or in a line until someone
// there is. Where Souls hold still it always does, and paused, its eyes shut.

const styles = stylex.create({
  box: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    userSelect: "none",
  },
  canvas: { display: "block", width: "100%", height: "100%" },
  asleep: { filter: "grayscale(1)" },
  plain: { width: "50%" },
});

const sizes = stylex.create({
  card: { width: "11rem", height: "11rem" },
  hero: { width: "15rem", height: "15rem" },
  /** As large as the box it is put in. */
  fill: { width: "100%", height: "100%" },
});

/** How far off the pointer still turns its head, in px. */
const NEAR = 420;

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

/** What one in a line does as others there are pointed at. */
export interface InLine {
  /** The one of them that is pointed at. */
  chosen: boolean;
  /** Which way another stands that is, from -1 to 1; none where none is. */
  toward: number | undefined;
}

export const SoulFigure = ({
  design,
  asleep = false,
  still = false,
  size,
  inLine,
  entrance,
  onDrawn,
}: {
  design: SoulDesign;
  /** Paused: it stands there in grey, its eyes shut. */
  asleep?: boolean;
  /** It moves only while it is pointed at. */
  still?: boolean;
  size: keyof typeof sizes;
  inLine?: InLine;
  /** How it comes in; undefined again, it stands there. */
  entrance?: Entrance;
  /** It is drawn for the first time, where it moves. */
  onDrawn?: () => Promise<void> | void;
}) => {
  const { soul, colours } = design;
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const standing = useRef<Figure>(null);
  const place = useRef<Place>(null);
  const pointed = usePointed(box);
  const plain = usePlain();
  const motionless = useMotionless();
  // Never 0, from which it would do the same thing for ever.
  const seed = 1 + (useSeed() % 11);
  const stands = still || inLine !== undefined;
  const waves = inLine?.chosen ?? pointed;
  const toward = inLine?.toward;
  /** As it is now, for the loop to read. */
  const now = useRef({ pointed, toward });

  useEffect(() => {
    now.current = { pointed, toward };
    place.current?.wake();
  }, [pointed, toward]);
  useEffect(() => {
    if (waves && standing.current?.act !== "wave") {
      standing.current?.wave();
      place.current?.wake();
    }
  }, [waves]);

  useEffect(() => {
    standing.current?.enter(entrance);
    place.current?.wake();
  }, [entrance]);
  const tell = useEffectEvent(() => {
    void onDrawn?.();
  });
  /** Another figure, as its look changed, goes on where the one before it was. */
  const takeOver = useEffectEvent((figure: Figure) => {
    if (entrance !== undefined) {
      figure.enter(entrance);
    }
  });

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
      const figure = drawing.mountFigure(
        at,
        { soul, colours },
        { seed, asleep }
      );
      if (motionless) {
        // One picture, and another only once its box asks for a canvas of another size.
        let drawnIn = 0;
        const watch = new ResizeObserver(() => {
          const wide = around.clientWidth;
          const next = drawing.canvasSize(wide);
          if (wide > 0 && next !== drawnIn) {
            drawnIn = next;
            figure.step(0.001);
          }
        });
        watch.observe(around);
        stop = () => {
          watch.disconnect();
          figure.stop();
        };
        return;
      }
      standing.current = figure;
      takeOver(figure);
      const toPointer = (pointer: { x: number; y: number }) => {
        const { left, top, width, height } = around.getBoundingClientRect();
        const x = pointer.x - (left + width / 2);
        const y = pointer.y - (top + height * 0.3);
        const far = Math.hypot(x, y);
        figure.look(
          clamp(x / 260),
          clamp(y / 260),
          far < NEAR ? 1 - (far / NEAR) * 0.5 : 0
        );
      };
      let told = false;
      const staged = drawing.onStage(
        // Not its canvas: coming in, that is off the stage at times.
        around,
        (seconds, pointer) => {
          const { pointed: over, toward: side } = now.current;
          if (!stands || over) {
            toPointer(pointer);
          } else {
            figure.look(side ?? 0, 0, side === undefined ? 0 : 1);
          }
          figure.step(seconds);
          if (!told && figure.drawn) {
            told = true;
            tell();
          }
        },
        stands || asleep
          ? () =>
              (asleep ||
                (!now.current.pointed && now.current.toward === undefined)) &&
              figure.settled
          : undefined
      );
      place.current = staged;
      stop = () => {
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
  }, [soul, colours, seed, asleep, stands, motionless, plain]);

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
        <canvas ref={canvas} {...stylex.props(styles.canvas)} />
      )}
    </span>
  );
};
