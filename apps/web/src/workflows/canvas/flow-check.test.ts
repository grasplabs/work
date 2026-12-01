import { describe, expect, test } from "vite-plus/test";

import { collisionsOf, placeMarks } from "./flow-check.ts";
import { edgesFrom } from "./flow-graph.tsx";
import { linesOf } from "./flow-lab.tsx";
import { EDGE_ROOM, SLOT_H, place, rowLimit } from "./flow-layouts.ts";
import type { LayoutName, Placement, RouteBox } from "./flow-layouts.ts";
import { labSamples } from "./sample-lab.ts";

// Every layout of the lab, on every sample, in rooms the size of a 1440
// and a 1280 window's canvas and narrower ones: no line runs through a
// card, and no label or + sits on a card, a turn's line or another mark.

const words = {
  branch: (kind: string) => (kind === "each" ? "For each" : "If true"),
  otherwise: "Otherwise",
  next: "Next one",
};

const layouts: readonly LayoutName[] = [
  "fill",
  "phases",
  "spine",
  "rows",
  "wrap",
  "down",
  "columns",
];

// The canvas at 100% beside the sidebar in a 1440 and a 1280 window, and narrower.
const rooms = [
  { width: 1186, height: 780 },
  { width: 1026, height: 700 },
  { width: 1100, height: 780 },
  { width: 700, height: 900 },
];

/** A slot's box, as the cards stand before they are measured. */
const boxOf =
  (placement: Placement) =>
  (key: string): RouteBox | undefined => {
    const group = placement.groups.get(key);
    if (group !== undefined) {
      return {
        left: group.left,
        top: group.top,
        right: group.left + group.width,
        bottom: group.top + group.height,
      };
    }
    const slot = placement.slots.get(key);
    return slot === undefined
      ? undefined
      : {
          left: slot.x,
          top: slot.y,
          right: slot.x + placement.slotW,
          bottom: slot.y + SLOT_H,
        };
  };

describe("the layout lab", () => {
  test("no layout draws a collision on any sample", () => {
    const found: string[] = [];
    for (const sample of labSamples) {
      const edges = edgesFrom(sample.tasks, words);
      for (const layout of layouts) {
        for (const serpentine of [false, true]) {
          for (const room of rooms) {
            const placement = place(
              layout,
              sample.tasks,
              sample.phases,
              room,
              serpentine
            );
            const box = boxOf(placement);
            const lines = linesOf(placement, edges, box);
            const cards = new Map(
              [...placement.slots.keys()].flatMap((key) => {
                const each = box(key);
                return each === undefined ? [] : [[key, each] as const];
              })
            );
            const marks = placeMarks(lines, [...cards.values()]);
            // At 100% nothing reaches past the canvas's width.
            if (layout === "fill" || layout === "phases") {
              const right = Math.max(
                ...[...cards.values()].map((card) => card.right),
                ...lines.flatMap((line) => line.points.map((point) => point.x))
              );
              // Every card stands within the width a row may take, and the
              // drawing with its edge room within the canvas's visible width.
              const cardRight = Math.max(
                ...[...cards.values()].map((card) => card.right)
              );
              if (cardRight > rowLimit(room.width)) {
                found.push(
                  `${sample.id} ${layout} ${String(room.width)}: a card ends at ${String(Math.round(cardRight))}, past ${String(rowLimit(room.width))}`
                );
              }
              if (placement.width + EDGE_ROOM * 2 > room.width) {
                found.push(
                  `${sample.id} ${layout} ${String(room.width)}: the drawing is ${String(Math.round(placement.width + EDGE_ROOM * 2))} wide`
                );
              }
              // A row's last line turns down just past its card (its stub, 20px): within the edge.
              if (right > rowLimit(room.width) + 28) {
                found.push(
                  `${sample.id} ${layout} ${String(room.width)}: reaches ${String(Math.round(right))} past ${String(rowLimit(room.width))}`
                );
              }
            }
            for (const collision of collisionsOf(cards, lines, marks)) {
              found.push(
                `${sample.id} ${layout}${serpentine ? " serpentine" : ""} ${String(room.width)}: ${collision.kind} ${collision.what}`
              );
            }
          }
        }
      }
    }
    expect(found).toStrictEqual([]);
  });
});
