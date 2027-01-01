import { describe, expect, it } from "vite-plus/test";

import {
  hasWords,
  layOf,
  liesFlat,
  pressY,
  settingIn,
  TITLE_LINE,
} from "./deck-lay.ts";
import type { Lying, Span, Spot } from "./deck-lay.ts";
import { alone, headIn } from "./stage/stephen.ts";

// Where the cards lie once they choose between them (deck-lay.ts): all of
// them in sight and none over another, however many there are, on whatever
// screen they have.

const kept = (many: number): Lying[] =>
  Array.from({ length: many }, () => ({ place: "kept", taller: 0 }));

/** The sides of a card where it lies. */
const sides = ({ x, y, width, height, scale }: Spot, span: Span) => ({
  left: span.width / 2 + x - (width * scale) / 2,
  right: span.width / 2 + x + (width * scale) / 2,
  top: y - (height * scale) / 2,
  bottom: y + (height * scale) / 2,
});

const screens: [string, Span][] = [
  ["a laptop", { width: 1440, height: 820 }],
  ["a small window", { width: 780, height: 600 }],
  ["a phone", { width: 390, height: 780 }],
  ["a small phone", { width: 320, height: 568 }],
  ["the smallest phone on its side", { width: 568, height: 272 }],
  ["a phone on its side", { width: 667, height: 319 }],
  ["a larger phone on its side", { width: 844, height: 334 }],
];

describe(layOf, () => {
  it.each(screens)("keeps five cards in sight and apart on %s", (_, span) => {
    const spots = layOf(kept(5), span, { all: true, mine: null });
    const cards = spots.map((spot) => sides(spot, span));
    const outside = cards.filter(
      ({ left, right, top, bottom }) =>
        left < 0 || right > span.width || top < 0 || bottom > span.height
    );
    const over = cards.filter((one, at) =>
      cards
        .slice(at + 1)
        .some(
          (other) =>
            one.left < other.right &&
            other.left < one.right &&
            one.top < other.bottom &&
            other.top < one.bottom
        )
    );

    // Two lines of a name fit on each, with what they said above it or its light beside it.
    const flat = liesFlat(span, 5);
    const cut = spots.filter((spot) => {
      const { size, lines, named } = settingIn(spot, { flat, longest: 40 });
      const high = 2 * size * TITLE_LINE;
      return lines < 2 || high > (flat ? spot.height : named - 22);
    });

    expect({ outside, over, cut }).toStrictEqual({
      outside: [],
      over: [],
      cut: [],
    });
  });

  it.each(screens)(
    "keeps the one they chose clear of what there is to press on %s",
    (_, span) => {
      const ring = 5;
      const over = [2, 3, 4, 5].flatMap((many) =>
        [0, many - 1].filter((mine) => {
          const spot = layOf(kept(many), span, { all: true, mine })[mine];
          return (
            spot === undefined ||
            sides(spot, span).bottom + ring * spot.scale > pressY(span, many)
          );
        })
      );

      expect(over).toStrictEqual([]);
    }
  );
});

describe(hasWords, () => {
  const now: Lying = { place: "now", taller: 0 };
  const isIn = (span: Span) =>
    layOf([now], span, { all: false, mine: null }).map((spot) => ({
      words: hasWords(spot, "Matching every invoice by hand"),
      pressed: pressY(span, null) + 44 <= span.height,
      clear: sides(spot, span).bottom < pressY(span, null),
    }))[0];

  it.each(screens)(
    "keeps the card before them clear of what there is to press on %s, with what they said where it has room",
    (_, span) => {
      expect(isIn(span)).toStrictEqual({
        words: span.height > 300,
        pressed: true,
        clear: true,
      });
    }
  );
});

describe(settingIn, () => {
  it.each(screens)(
    "leaves room for the longest name under what they said on %s",
    (_, span) => {
      const over = [2, 3, 4, 5].filter((many) => {
        const [spot] = layOf(kept(many), span, { all: true, mine: null });
        if (spot === undefined || liesFlat(span, many)) {
          return false;
        }
        const { saidLines, named } = settingIn(spot, {
          flat: false,
          longest: 90,
        });
        // The edges of the card, those of the light, and the bubble's own.
        return 18 + 28 + 21 + saidLines * 21 + named > spot.height;
      });

      expect(over).toStrictEqual([]);
    }
  );
});

describe(headIn, () => {
  const spot = { x: 160, top: 176, size: 300 };

  it.each([
    ["stays where he was with room enough", { top: 150, bottom: 400 }, 300],
    ["is smaller where there is less", { top: 150, bottom: 230 }, 200],
    ["is gone where there is none", { top: 150, bottom: 180 }, 0],
  ])("%s, and his head never lies under a card", (_, gap, size) => {
    const his = headIn(spot, gap);

    expect({
      size: Math.round(his.size),
      under: his.top + his.size * 0.36 > gap.bottom + 0.01,
      over: his.top < gap.top,
    }).toStrictEqual({ size, under: false, over: false });
  });
});

describe(alone, () => {
  it("never produces a negative size when a landscape keyboard leaves less than 146 px of height", () => {
    const spot = alone("across", 568, 120, 80);

    expect(spot.size).toBe(0);
  });
});
