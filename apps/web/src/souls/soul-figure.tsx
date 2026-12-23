import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import type { Figure } from "@grasp-os/souls/draw";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef } from "react";

import { loadDrawing, usePlain } from "./drawing.ts";
import { PlainHead } from "./plain-head.tsx";
import { useSeed } from "./soul-head.tsx";
import { usePointed } from "./use-pointed.ts";

// A Soul's whole figure, alive where it is what the page is about: it
// breathes, looks to the pointer, and waves when it is pointed at. Under
// reduced motion it stands still.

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
});

/** How far off the pointer still turns its head, in px. */
const NEAR = 420;

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

export const SoulFigure = ({
  look,
  asleep = false,
  size,
}: {
  look: Look;
  /** Paused: it stands there in grey. */
  asleep?: boolean;
  size: keyof typeof sizes;
}) => {
  const { shape, hue } = look;
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const standing = useRef<Figure>(null);
  const pointed = usePointed(box);
  const plain = usePlain();
  const seed = useSeed() % 11;

  useEffect(() => {
    if (pointed && standing.current?.act !== "wave") {
      standing.current?.do("wave");
    }
  }, [pointed]);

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
      const figure = drawing.mountFigure(at, designOf({ shape, hue }), {
        seed,
      });
      standing.current = figure;
      const leave = drawing.onStage(at, (seconds, pointer) => {
        const { left, top, width, height } = around.getBoundingClientRect();
        const x = pointer.x - (left + width / 2);
        const y = pointer.y - (top + height * 0.3);
        const far = Math.hypot(x, y);
        figure.look(
          clamp(x / 260),
          clamp(y / 260),
          far < NEAR ? 1 - (far / NEAR) * 0.5 : 0
        );
        figure.step(seconds);
      });
      stop = () => {
        leave();
        figure.stop();
        standing.current = null;
      };
    };
    void start();
    return () => {
      gone = true;
      stop?.();
    };
  }, [shape, hue, seed]);

  return (
    <span
      aria-hidden="true"
      data-slot="soul-figure"
      ref={box}
      {...stylex.props(styles.box, sizes[size], asleep && styles.asleep)}
    >
      {plain ? (
        <span {...stylex.props(styles.plain)}>
          <PlainHead look={look} />
        </span>
      ) : (
        <canvas ref={canvas} {...stylex.props(styles.canvas)} />
      )}
    </span>
  );
};
