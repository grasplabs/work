import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { PointerEvent } from "react";

import { curved } from "./flow-graph.tsx";
import type { Point } from "./flow-layouts.ts";

// Lines dragged by hand on the canvas (concept/workflow-canvas only).
//
// Out of a socket: under a card the pointer is on, its foot shows a
// socket to drag; the line follows the pointer as a dashed curve, the
// card it would go to rings, and letting go there moves that card to come
// right after this one. The workflow is a path with branches, not a free
// graph, so a line can't end just anywhere: it brings the step it is
// dropped on. Esc or letting go elsewhere drops nothing.
//
// From the palette: a kind of step dragged onto the canvas lights the
// line it would go on, the nearest to the pointer, and goes in there.

/** The palette's drag: the kind of step it carries. */
export const STEP_DRAG = "application/x-grasp-step";

/** A line being dragged out of a socket: where it starts, where the pointer is, the card under it. */
interface Pulled {
  from: string;
  start: Point;
  at: Point;
  over: string | null;
}

const styles = stylex.create({
  // The socket to drag, at the card's foot, shown under a pointer on the card.
  socket: {
    position: "absolute",
    insetBlockEnd: `calc(-1 * ${space["2"]})`,
    insetInlineStart: "50%",
    zIndex: 2,
    width: space["4"],
    height: space["4"],
    padding: 0,
    transform: "translateX(-50%)",
    borderRadius: radius.full,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.mintDeep,
    backgroundColor: colors.card,
    cursor: "crosshair",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      ":focus-visible": 1,
    },
    transitionProperty: "opacity",
    transitionDuration: duration.hover,
  },
  // The line being dragged: dashed, in the accent.
  pulling: {
    fill: "none",
    stroke: colors.mintDeep,
    strokeWidth: size.lineStrong,
    strokeDasharray: "5 5",
    vectorEffect: "non-scaling-stroke",
  },
  lines: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
    zIndex: 3,
  },
  // The card it would go to: ringed in the accent.
  target: {
    position: "absolute",
    zIndex: 2,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.ring}`,
    pointerEvents: "none",
  },
});

const at = stylex.create({
  box: (x: number, y: number, width: number, height: number) => ({
    left: x,
    top: y,
    width,
    height,
  }),
});

/** Where a pointer stands in `drawing`'s own pixels, at any zoom. */
export const pointIn = (
  drawing: HTMLElement,
  clientX: number,
  clientY: number
): Point => {
  const box = drawing.getBoundingClientRect();
  const scale = drawing.offsetWidth === 0 ? 1 : box.width / drawing.offsetWidth;
  return { x: (clientX - box.left) / scale, y: (clientY - box.top) / scale };
};

/** The card under a pointer, by its key: none for the end, a repeat's bracket, or `from` itself. */
const cardAt = (
  clientX: number,
  clientY: number,
  from: string
): string | null => {
  const key =
    document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>("[data-node]")?.dataset.node ?? null;
  return key === null ||
    key === from ||
    key === "end" ||
    key === "start" ||
    key.startsWith("group:")
    ? null
    : key;
};

/** Dragging a line out of a socket, and what it draws while it is dragged. */
export const useConnect = (
  drawing: HTMLElement | null,
  onConnect: ((from: string, to: string) => void) | undefined
) => {
  const { t } = useLingui();
  const [pulled, setPulled] = useState<Pulled | null>(null);
  /** The socket under card `key`, to drag a line out of. */
  const socket = (key: string) =>
    onConnect === undefined || drawing === null ? null : (
      <button
        aria-label={t`Drag to bring a step here`}
        onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
          // The socket's drag is a line's, not the card's or the canvas's.
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          const box = event.currentTarget.getBoundingClientRect();
          const start = pointIn(
            drawing,
            box.left + box.width / 2,
            box.top + box.height / 2
          );
          setPulled({ from: key, start, at: start, over: null });
        }}
        onPointerMove={(event) => {
          if (pulled === null) {
            return;
          }
          setPulled({
            ...pulled,
            at: pointIn(drawing, event.clientX, event.clientY),
            over: cardAt(event.clientX, event.clientY, pulled.from),
          });
        }}
        onPointerUp={() => {
          const over = pulled?.over ?? null;
          if (pulled !== null && over !== null) {
            onConnect(pulled.from, over);
          }
          setPulled(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setPulled(null);
          }
        }}
        type="button"
        {...stylex.props(styles.socket)}
      />
    );
  /** The dashed line while it is dragged, and a ring round the card it would bring. */
  const drawn = (
    boxOf: (
      key: string
    ) => { x: number; y: number; w: number; h: number } | undefined
  ) => {
    if (pulled === null) {
      return null;
    }
    const target = pulled.over === null ? undefined : boxOf(pulled.over);
    const { start, at: end } = pulled;
    const middle = (start.y + end.y) / 2;
    return (
      <>
        <svg aria-hidden="true" {...stylex.props(styles.lines)}>
          <path
            d={curved([
              start,
              { x: start.x, y: start.y + 1 },
              { x: start.x, y: middle },
              { x: end.x, y: middle },
              { x: end.x, y: end.y - 1 },
              end,
            ])}
            {...stylex.props(styles.pulling)}
          />
        </svg>
        {target === undefined ? null : (
          <span
            {...stylex.props(
              styles.target,
              at.box(target.x, target.y, target.w, target.h)
            )}
          />
        )}
      </>
    );
  };
  return { socket, drawn };
};

/** The squared distance from `point` to the stretch from `a` to `b`. */
const distanceTo = (point: Point, a: Point, b: Point): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const along =
    length === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)
        );
  const x = a.x + along * dx - point.x;
  const y = a.y + along * dy - point.y;
  return x * x + y * y;
};

/** Of `lines`, the one nearest to `point`, by its key. */
export const nearestLine = (
  lines: readonly { key: string; points: readonly Point[] }[],
  point: Point
): string | undefined => {
  let best: { key: string; distance: number } | undefined;
  for (const line of lines) {
    for (const [index, a] of line.points.entries()) {
      const b = line.points[index + 1];
      if (b === undefined) {
        continue;
      }
      const distance = distanceTo(point, a, b);
      if (best === undefined || distance < best.distance) {
        best = { key: line.key, distance };
      }
    }
  }
  return best?.key;
};
