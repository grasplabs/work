import { describe, expect, test } from "vite-plus/test";

import { collisionsOf, placeMarks } from "./flow-check.ts";
import { edgesFrom } from "./flow-graph.tsx";
import { linesOf } from "./flow-lab.tsx";
import { crossingsOf, place } from "./flow-layouts.ts";
import type { LayoutName, Placement, RouteBox } from "./flow-layouts.ts";
import { labSamples } from "./sample-lab.ts";

// Every layout, on every sample, the nested one too, in rooms the
// size of a 1440 and a 1280 window's canvas and a narrow one: no line runs
// through a card, no label or + sits on a card, a turn's line or another
// mark, no two lines cross, and every step at every depth has its card.

const words = {
  branch: (kind: string) => (kind === "each" ? "For each" : "If true"),
  otherwise: "Otherwise",
  next: "Next one",
};

// The canvas at 100% beside the sidebar in a 1440 and a 1280 window, and a narrow one.
const rooms = [
  { width: 1186, height: 780 },
  { width: 1026, height: 700 },
  { width: 700, height: 900 },
];

/** Every layout the lab offers: down, phases to the right in columns, and in rows. */
const layouts: readonly LayoutName[] = ["down", "columns", "rows"];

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
          bottom: slot.y + placement.slotH,
        };
  };

describe("the canvas's layout", () => {
  test("draws every sample with no collision and no crossing", () => {
    const found: string[] = [];
    for (const sample of labSamples) {
      const edges = edgesFrom(sample.tasks, words);
      for (const [layout, room, technical] of layouts.flatMap((each) =>
        rooms.flatMap((size) => [
          [each, size, false] as const,
          [each, size, true] as const,
        ])
      )) {
        const placement = place(
          sample.tasks,
          sample.phases,
          room,
          layout,
          technical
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
        const at = `${sample.id} ${layout}${technical ? " technical" : ""} ${String(room.width)}`;
        for (const edge of edges) {
          for (const key of [edge.from, edge.to]) {
            if (box(key) === undefined) {
              found.push(`${at}: no card for ${key}`);
            }
          }
        }
        for (const collision of collisionsOf(cards, lines, marks)) {
          found.push(`${at}: ${collision.kind} ${collision.what}`);
        }
        const crossings = crossingsOf(lines.map((line) => line.points));
        if (crossings > 0) {
          found.push(`${at}: ${String(crossings)} crossings`);
        }
      }
    }
    expect([...new Set(found)]).toStrictEqual([]);
  });
});
