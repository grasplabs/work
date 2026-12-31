import { describe, expect, it } from "vite-plus/test";

import { layOf } from "./deck-lay.ts";
import type { Lying, Span, Spot } from "./deck-lay.ts";
import { narrowCardsSpot } from "./stage/stephen.ts";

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
];

describe(layOf, () => {
  it.each(screens)("keeps five cards in sight and apart on %s", (_, span) => {
    const cards = layOf(kept(5), span, { all: true, mine: null }).map((spot) =>
      sides(spot, span)
    );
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

    expect({ outside, over }).toStrictEqual({ outside: [], over: [] });
  });
});

describe(narrowCardsSpot, () => {
  it("hides the decorative head on tight phone viewports and fits between the question and stack when room exists", () => {
    const header = 58;
    const tall: Span = { width: 390, height: 780 };
    const stackTop =
      header +
      Math.min(
        ...layOf(
          kept(5),
          { width: tall.width, height: tall.height - header },
          {
            all: true,
            mine: null,
          }
        ).map(
          (spot) =>
            sides(spot, { width: tall.width, height: tall.height - header }).top
        )
      );
    const onTall = narrowCardsSpot(tall.width, tall.height);

    expect({
      smallPhone: narrowCardsSpot(320, 568),
      landscapePhone: narrowCardsSpot(667, 375),
      fitsBelowQuestion: onTall !== null && onTall.top >= 176,
      fitsAboveStack: onTall !== null && onTall.top + onTall.size <= stackTop,
    }).toStrictEqual({
      smallPhone: null,
      landscapePhone: null,
      fitsBelowQuestion: true,
      fitsAboveStack: true,
    });
  });
});
