import { describe, expect, test } from "vite-plus/test";

import { collisionsOf, placeMarks } from "./flow-check.ts";
import { edgesFrom } from "./flow-graph.tsx";
import { linesOf } from "./flow-lab.tsx";
import { SLOT_H, SLOT_W, place } from "./flow-layouts.ts";
import type { LayoutName, Placement, RouteBox } from "./flow-layouts.ts";
import { labSamples } from "./sample-lab.ts";

// Every layout of the lab, on every sample, in a room the size of a
// 1440 by 900 window's canvas and a narrow one: no line runs through a
// card, and no label or + sits on a card, a turn's line or another mark.

const words = {
  branch: (kind: string) => (kind === "each" ? "For each" : "If true"),
  otherwise: "Otherwise",
  next: "Next one",
};

const layouts: readonly LayoutName[] = [
  "spine",
  "rows",
  "wrap",
  "down",
  "columns",
];

const rooms = [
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
          right: slot.x + SLOT_W,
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
