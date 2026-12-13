import { describe, expect, it } from "vite-plus/test";

import { seeded } from "../brain/reveal-motion.ts";
import { directGlances } from "./card-glances.ts";
import type { GlanceCard, Point } from "./card-glances.ts";

const scene = (count: number) => {
  let now = 0;
  let next: { at: number; run: () => void } | undefined;
  const clock = {
    now: () => now,
    after(ms: number, run: () => void) {
      expect(next).toBeUndefined();
      next = { at: now + ms, run };
      return () => {
        next = undefined;
      };
    },
  };
  const advance = (ms: number) => {
    const end = now + ms;
    while (next !== undefined && next.at <= end) {
      const { at, run } = next;
      now = at;
      next = undefined;
      run();
    }
    now = end;
  };
  const moves: { id: number; at: number; to: Point | null }[] = [];
  const cards = Array.from({ length: count }, (_, id): GlanceCard => ({
    paused: id === 4,
    position: () => ({
      x: (id % 3) * 372,
      y: Math.floor(id / 3) * 124,
      width: 360,
      height: 112,
    }),
    title: () => ({
      x: (id % 3) * 372 - 260,
      y: Math.floor(id / 3) * 124 - 24,
    }),
    lookAt: (to) => {
      moves.push({ id, at: now, to });
    },
  }));
  const director = directGlances(clock, seeded(18));
  return { cards, director, moves, advance, waiting: () => next !== undefined };
};

describe("the Agents grid", () => {
  it("gives each agent long rests and pairs only awake neighbours, with one looking away first", () => {
    const { director, cards, moves, advance } = scene(50);
    director.update(cards, false, false);
    advance(600_000);
    director.update([], false, false);
    const looking = new Map<number, Point>();
    const last = new Map<number, number>();
    const returns: number[] = [];
    const pairs: Map<number, Point>[] = [];
    for (const { id, at, to } of moves) {
      expect(id).not.toBe(4);
      if (to === null) {
        looking.delete(id);
        returns.push(at);
        continue;
      }
      expect(at - (last.get(id) ?? -Infinity)).toBeGreaterThanOrEqual(14_000);
      last.set(id, at);
      looking.set(id, to);
      expect(looking.size).toBeLessThanOrEqual(2);
      if (looking.size === 2) {
        pairs.push(new Map(looking));
      }
    }
    expect(pairs.length).toBeGreaterThan(0);
    for (const pair of pairs) {
      for (const [from, target] of pair) {
        const other = [...pair.keys()].find((key) => key !== from);
        const origin = cards[from]?.position();
        const partner =
          other === undefined ? undefined : cards[other]?.position();
        expect(target).toMatchObject({ x: partner?.x, y: partner?.y });
        const dx = Math.abs(target.x - (origin?.x ?? 0));
        const dy = Math.abs(target.y - (origin?.y ?? 0));
        expect([
          [372, 0],
          [0, 124],
        ]).toContainEqual([dx, dy]);
      }
    }
    expect(new Set(returns).size).toBe(returns.length);
    expect(looking.size).toBe(0);
  });

  it("suspends the clock and pointer when hidden, reduced, off screen or asleep", () => {
    const { cards, director, moves, advance, waiting } = scene(5);
    const point = { x: 10, y: 30 };
    for (const [reduced, hidden] of [
      [true, false],
      [false, true],
    ] as const) {
      director.update(cards, reduced, hidden);
      for (const card of cards) {
        director.point(card, point);
      }
      advance(60_000);
      expect(waiting()).toBeFalsy();
    }
    director.update(cards.slice(4), false, false);
    for (const card of cards) {
      director.point(card, point);
    }
    advance(60_000);
    expect(moves).toStrictEqual([]);
    director.update(cards, false, false);
    advance(4500);
    director.update([], false, false);
    expect(moves.map(({ to }) => to !== null)).toStrictEqual([true, false]);
    expect(waiting()).toBeFalsy();
  });

  it("honours Tab before scrolling the card into view and returns to its title after a pointer leaves", () => {
    const { director, cards, moves, advance, waiting } = scene(6);
    const first = cards.at(0);
    const last = cards.at(-1);
    if (!(first && last)) {
      throw new Error("Expected two cards");
    }
    director.update([first], false, false);
    director.focus(last, true);
    expect(moves).toStrictEqual([]);
    director.update(cards, false, false);
    advance(60_000);
    const pointer = { x: 10, y: 30 };
    director.point(first, pointer);
    director.point(first, null);
    advance(60_000);
    expect(moves.map(({ id, to }) => [id, to])).toStrictEqual([
      [5, last.title()],
      [5, null],
      [0, pointer],
      [0, null],
      [5, last.title()],
    ]);
    director.focus(last, false);
    expect(waiting()).toBeTruthy();
    director.update([], false, false);
  });

  it("hands a fast pointer sweep to the last card without a third simultaneous shift", () => {
    const { cards, director, moves, advance } = scene(3);
    director.update(cards, false, false);
    const point = { x: 43, y: 19 };
    for (const card of cards) {
      director.point(card, point);
    }
    expect(moves.map(({ id }) => id)).toStrictEqual([0, 0, 1, 1]);
    advance(300);
    expect(moves.at(-1)).toMatchObject({ id: 2, to: point });
    director.update(cards, true, false);
    expect(moves.at(-1)).toMatchObject({ id: 2, to: null });
  });
});
