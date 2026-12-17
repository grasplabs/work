import type { Locale } from "../i18n.ts";

// The five flags of the language cards, drawn by hand as they are, in
// their own full colours, all in one shape (3 by 2) so they stand as a set.
// English is the United Kingdom's, as in the setup (onboarding/flags.ts).

/** A flag's own measure: what `paintFlag` draws in, whatever size it comes out. */
const wide = 45;
const high = 30;

type Band = readonly [colour: string, share: number];

const bandsOf: Record<
  Exclude<Locale, "en">,
  { run: "down" | "across"; bands: readonly Band[] }
> = {
  nl: {
    run: "down",
    bands: [
      ["#c8102e", 1],
      ["#ffffff", 1],
      ["#0b3fa0", 1],
    ],
  },
  de: {
    run: "down",
    bands: [
      ["#000000", 1],
      ["#dd0000", 1],
      ["#ffcc00", 1],
    ],
  },
  es: {
    run: "down",
    bands: [
      ["#c60b1e", 1],
      ["#ffc400", 2],
      ["#c60b1e", 1],
    ],
  },
  fr: {
    run: "across",
    bands: [
      ["#000091", 1],
      ["#ffffff", 1],
      ["#e1000f", 1],
    ],
  },
};

const line = (
  context: CanvasRenderingContext2D,
  colour: string,
  width: number,
  ways: readonly (readonly [number, number, number, number])[]
) => {
  context.strokeStyle = colour;
  context.lineWidth = width;
  context.beginPath();
  for (const [fromX, fromY, toX, toY] of ways) {
    context.moveTo(fromX, fromY);
    context.lineTo(toX, toY);
  }
  context.stroke();
};

const diagonals = [
  [0, 0, wide, high],
  [wide, 0, 0, high],
] as const;
const cross = [
  [wide / 2, 0, wide / 2, high],
  [0, high / 2, wide, high / 2],
] as const;

/** The Union Jack, its red diagonals set off against the white ones as they should be. */
const paintUnion = (context: CanvasRenderingContext2D) => {
  const [x, y] = [wide / 2, high / 2];
  context.fillStyle = "#012169";
  context.fillRect(0, 0, wide, high);
  line(context, "#ffffff", 6, diagonals);
  // Each red arm lies on one side of its white one: cut to the four wedges that side is in.
  context.save();
  context.beginPath();
  for (const [toX, toY, sideX, sideY] of [
    [wide, high, wide, y],
    [0, high, x, high],
    [0, 0, 0, y],
    [wide, 0, x, 0],
  ] as const) {
    context.moveTo(x, y);
    context.lineTo(toX, toY);
    context.lineTo(sideX, sideY);
    context.closePath();
  }
  context.clip();
  line(context, "#c8102e", 4, diagonals);
  context.restore();
  line(context, "#ffffff", 10, cross);
  line(context, "#c8102e", 6, cross);
};

/** Draws a language's flag flat over a canvas, edge to edge. */
export const paintFlag = (
  context: CanvasRenderingContext2D,
  locale: Locale,
  { width, height }: { width: number; height: number }
) => {
  context.setTransform(width / wide, 0, 0, height / high, 0, 0);
  if (locale === "en") {
    paintUnion(context);
  } else {
    const { run, bands } = bandsOf[locale];
    let total = 0;
    for (const [, share] of bands) {
      total += share;
    }
    let from = 0;
    for (const [colour, share] of bands) {
      context.fillStyle = colour;
      // Each band runs on under the next, so no light shows between two of them.
      const at = from / total;
      if (run === "down") {
        context.fillRect(0, at * high, wide, high);
      } else {
        context.fillRect(at * wide, 0, wide, high);
      }
      from += share;
    }
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
};
