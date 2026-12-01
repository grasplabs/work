import { describe, expect, test } from "vite-plus/test";

import { collisionsOf, placeMarks } from "./flow-check.ts";
import { edgesFrom } from "./flow-graph.tsx";
import { linesOf } from "./flow-lab.tsx";
import { crossingsOf, place } from "./flow-layouts.ts";
import type {
  CardSize,
  LayoutName,
  Placement,
  RouteBox,
} from "./flow-layouts.ts";
import { labSamples } from "./sample-lab.ts";

// Both ways the flow reads, on every sample, the nested one too, with
// rich cards and compact ones: no line runs through a card, no label or +
// sits on a card, a turn's line or another mark, no two lines cross, and
// every step at every depth has its card.

const words = {
  branch: (kind: string) => (kind === "each" ? "For each" : "If true"),
  otherwise: "Otherwise",
  next: "Next one",
};

/** Both ways the lab offers: down, and phases to the right in columns. */
const layouts: readonly LayoutName[] = ["down", "columns"];

/** Both card sizes. */
const sizes: readonly CardSize[] = ["rich", "compact"];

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
      for (const [layout, cardSize] of layouts.flatMap((each) =>
        sizes.map((size) => [each, size] as const)
      )) {
        const placement = place(sample.tasks, sample.phases, layout, cardSize);
        const box = boxOf(placement);
        const lines = linesOf(placement, edges, box);
        const cards = new Map(
          [...placement.slots.keys()].flatMap((key) => {
            const each = box(key);
            return each === undefined ? [] : [[key, each] as const];
          })
        );
        const marks = placeMarks(lines, [...cards.values()]);
        const at = `${sample.id} ${layout} ${cardSize}`;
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
