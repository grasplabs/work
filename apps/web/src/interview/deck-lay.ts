import { NARROW } from "./stage/stephen.ts";

// Where every card of the deck lies (cards.tsx): the one before them now in
// the middle, those they kept set aside behind it, and at the end all of
// them beside each other, or under each other where there is no width.

/** What of a card its place is worked out from. */
export interface Lying {
  place: "waits" | "now" | "kept" | "out";
  /** How much higher it is than the others: all that was said about it stands on it. */
  taller: number;
}

export interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  turn: number;
  /** How far to the front. */
  front: number;
}

export interface Span {
  width: number;
  height: number;
}

/** How high a line of a name is, to its size. */
export const TITLE_LINE = 1.1;

/** Lower than this, as on a phone on its side, the card stands higher, so what there is to press has room under it. */
const LOW = 576;

/** As high as a card must be for a name, a sentence above it and the corner buttons above that, where there is that much. */
const roomy = ({ width, height }: Span) =>
  Math.min(height * 0.63, width < 400 ? 252 : 216);

/** How large the card before them is. */
export const cardSize = (span: Span) => {
  const { width, height } = span;
  return width < NARROW
    ? {
        width: Math.min(330, width - 40),
        height: Math.min(320, Math.max(height * 0.4, roomy(span))),
      }
    : {
        // Where it can't be high it is wide, so a name takes fewer lines.
        width: height < LOW ? 330 : Math.min(330, (width - 100) / 3),
        height: Math.min(330, Math.max(height * 0.44, roomy(span))),
      };
};

/** Longer than this a name is set smaller, so it stays within three lines. */
export const longName = 44;

/** Whether the card before them has room for a sentence under its corner buttons. Where it hasn't, it says how often it came up, and opens for the rest. */
export const hasWords = (
  { width, height }: Pick<Spot, "width" | "height">,
  name: string
): boolean => {
  const size = name.length > longName ? 22 : 28;
  // Nearly half as wide as high, a letter; the button to change the name stands beside it.
  const lines = Math.ceil((name.length * size * 0.47) / (width - 86));
  const named = Math.max(68, lines * size * TITLE_LINE + 18);
  return 16 + named + 104 <= height;
};

/** The card before them is a little larger than it lies, where there is width. */
const nowScale = ({ width }: Span) => (width < NARROW ? 1 : 1.1);

/** The middle of the card before them, from the top. */
export const nowY = (span: Span) => {
  const { width, height } = span;
  if (height < LOW) {
    // What there is to press stays in sight under it.
    const half = (cardSize(span).height * nowScale(span)) / 2;
    return Math.min(height * 0.48, height - 68 - half);
  }
  return height * (width < NARROW ? 0.555 : 0.575);
};

/** How wide each of `many` is beside the others. */
const besides = (span: Span, many: number) =>
  Math.min(
    cardSize(span).width,
    (span.width - 72 - (many - 1) * 16) / Math.max(1, many)
  );

/** On a phone on its side, and with many in a small window, their names have no room beside each other: they lie two by two, and what there is to press stands on one line. */
export const pressesBeside = (span: Span, many: number) =>
  span.width >= 520 &&
  (span.width < NARROW
    ? span.height < LOW
    : span.height < 440 || besides(span, many) < 165);

/** Whether each of `many` lies flat once they choose between them: its light at the start, its name beside it. */
export const liesFlat = (span: Span, many: number): boolean =>
  span.width < NARROW || pressesBeside(span, many);

/** Room for what there is to press under all of them. */
const pressed = (span: Span, many: number) => {
  if (pressesBeside(span, many)) {
    return 60;
  }
  if (span.width < NARROW) {
    // On the smallest phones the quiet links take two lines in some languages.
    return span.width < 360 ? 134 : 104;
  }
  return 100;
};

/** How far from the top what there is to press stands: under the card before them, or under the `many` they choose between. */
export const pressY = (span: Span, many: number | null): number => {
  const narrow = span.width < NARROW;
  return many === null
    ? nowY(span) +
        (cardSize(span).height * nowScale(span)) / 2 +
        (narrow ? 16 : 18)
    : span.height - pressed(span, many) + (liesFlat(span, many) ? 4 : 10);
};

/** Set aside: to both sides of him, or, on a phone, in a pile behind the one before them. */
const aside = (
  span: Span,
  back: number,
  at: number
): Omit<Spot, "width" | "height" | "front"> => {
  if (span.width < NARROW) {
    const depth = Math.min(3, back);
    return {
      x: 0,
      y: nowY(span) - 16 - depth * 12,
      scale: 0.92 - depth * 0.05,
      turn: 0,
    };
  }
  const side = at % 2 === 1 ? 1 : -1;
  const under = Math.floor(back / 2);
  return {
    x: side * (span.width * 0.355 + under * 14),
    y: span.height * 0.74 - under * 16,
    scale: 0.62 - under * 0.03,
    turn: side * (5 + under * 5),
  };
};

/** One of `many` beside each other, or under each other: the `nth`. */
const inRow = (span: Span, nth: number, many: number): Omit<Spot, "front"> => {
  const { height } = cardSize(span);
  const narrow = span.width < NARROW;
  const low = pressed(span, many);
  if (pressesBeside(span, many)) {
    const rows = Math.ceil(many / 2);
    const row = Math.floor(nth / 2);
    // Under what is asked there, on one line.
    const gap = span.height < 300 ? 6 : 10;
    const high = Math.min(88, (span.height - low - 66) / rows - gap);
    const half = Math.min(400, (span.width - 42) / 2);
    const alone = nth === many - 1 && nth % 2 === 0;
    return {
      x: alone ? 0 : (nth % 2 === 1 ? 1 : -1) * (half / 2 + 5),
      y: span.height - low - (rows - row) * (high + gap) + high / 2,
      width: half,
      height: high,
      scale: 1,
      turn: 0,
    };
  }
  if (narrow) {
    // On a small phone more of the room is theirs, so two lines of a name fit.
    const most = span.height < LOW ? 0.71 : 0.66;
    const high = Math.min(
      118,
      (span.height * (many > 3 ? most : 0.6) - low) / (Math.max(3, many) + 0.2)
    );
    return {
      x: 0,
      y: span.height - low - (many - nth) * (high + 10) + high / 2,
      width: span.width - 32,
      height: high,
      scale: 1,
      turn: 0,
    };
  }
  const gap = many > 3 ? 16 : 18;
  const wide = besides(span, many);
  const high = many > 3 ? Math.min(height, 300) : height;
  const scale = many > 3 ? 1 : 0.95;
  return {
    x: (nth - (many - 1) / 2) * (wide + gap),
    // The one they choose grows, and still stands clear of what there is to press.
    y: span.height - low - (high * scale) / 2 - 22,
    width: wide,
    height: high,
    scale,
    turn: 0,
  };
};

/** Where `many` of them begin, from the top, once they choose between them. */
export const stackTop = (span: Span, many: number): number => {
  if (many === 0) {
    return span.height - pressed(span, many);
  }
  const { y, height, scale } = inRow(span, 0, many);
  return y - (height * scale) / 2;
};

/**
 * Where each card lies in `span`. `all`: they went through them, and choose
 * between the ones they kept; `mine` is the one they chose, "none" of them,
 * or null.
 */
export const layOf = (
  cards: Lying[],
  span: Span,
  { all, mine }: { all: boolean; mine: number | "none" | null }
): Spot[] => {
  const size = cardSize(span);
  const kept = cards.flatMap(({ place }, at) => (place === "kept" ? [at] : []));
  return cards.map(({ place, taller }, at): Spot => {
    const middle = { x: 0, y: nowY(span), ...size, scale: 1, turn: 0 };
    if (place === "waits") {
      return { ...middle, scale: 0.2, front: 6 };
    }
    if (place === "out") {
      return {
        ...middle,
        y: span.height + size.height,
        scale: 0.7,
        turn: at % 2 === 1 ? 9 : -9,
        front: 6,
      };
    }
    if (place === "now") {
      const scale = nowScale(span);
      const more = Math.min(span.height * 0.2, taller);
      return {
        ...middle,
        // It grows upwards: what there is to press stays where it is.
        y: middle.y - (more / 2) * scale,
        height: size.height + more,
        scale,
        front: 9,
      };
    }
    const nth = kept.indexOf(at);
    if (!all) {
      return {
        ...size,
        ...aside(span, kept.length - 1 - nth, at),
        front: 1 + nth,
      };
    }
    const spot = inRow(span, nth, kept.length);
    // Those that lie flat are as wide as the room already.
    const chosen =
      (mine === at ? 1.045 : 0.94) - (liesFlat(span, kept.length) ? 0.04 : 0);
    return {
      ...spot,
      scale: spot.scale * (typeof mine === "number" ? chosen : 1),
      front: 6,
    };
  });
};

/** How wide the light is at the start of a card that lies flat: small on a low one, which leaves its name the room. */
export const lightWide = ({ height }: Pick<Spot, "height">): number =>
  height < 52 ? 38 : 72;

/** The room round what stands on a card that lies there. */
const EDGES = 16;

/** How high one line of what they said is, and how much its bubble and the light round it add. */
const said = { line: 21, round: 21 + 24 };

/** How what stands on the cards is set once all of them lie there. */
export interface Setting {
  /** How large their names are, in px, and in how many lines at most. */
  size: number;
  lines: number;
  /** How high the room for a name is at least, under its light. */
  named: number;
  /** In how many lines at most what they said is. */
  saidLines: number;
}

/**
 * How the words are set on cards that size: all names alike, as large as the
 * `longest` of them, in letters, fits.
 */
export const settingIn = (
  { width, height }: Pick<Spot, "width" | "height">,
  { flat, longest }: { flat: boolean; longest: number }
): Setting => {
  const wide = flat
    ? width - lightWide({ height }) - 16 - 26
    : width - EDGES - 24;
  // Beside its light a name has the whole height; under it, less than half.
  const high = flat ? height - 4 : (height - EDGES) * 0.45 - 22;
  const sizes = flat ? [20.8, 19, 17] : [24, 22, 20, 18];
  const needs = (size: number) =>
    // Half as wide as high, a letter; lines break at words, so none is full.
    Math.ceil((longest * size * 0.5) / (wide * 0.92));
  const fit = (size: number) =>
    Math.max(1, Math.floor(high / (size * TITLE_LINE)));
  const size =
    sizes.find((one) => needs(one) <= fit(one)) ?? sizes.at(-1) ?? 17;
  const lines = fit(size);
  const named = Math.max(
    height < 222 ? 68 : 92,
    Math.min(lines, needs(size)) * size * TITLE_LINE + 22
  );
  return {
    size,
    lines,
    named,
    saidLines: Math.max(
      1,
      Math.min(4, Math.floor((height - EDGES - named - said.round) / said.line))
    ),
  };
};

/**
 * Where a word of theirs hangs, on both sides of him, before it goes to its
 * card: the `nth` of `many`, `wide` px wide itself.
 */
export const wordSpot = (
  { width, height }: Span,
  nth: number,
  many: number,
  wide: number,
  his: number
): { x: number; y: number } => {
  const side = nth % 2 === 1 ? 1 : -1;
  const row = Math.floor(nth / 2);
  const kept = (x: number) => Math.max(10, Math.min(width - wide - 10, x));
  if (width < NARROW) {
    return {
      x: kept(width / 2 + side * width * 0.25 - wide / 2),
      y: height * 0.56 + row * 54,
    };
  }
  const rows = Math.max(1, Math.ceil(many / 2) - 1);
  const x =
    width / 2 +
    side * width * (0.3 + 0.075 * ((row * 2 + (side > 0 ? 1 : 0)) % 3)) -
    wide / 2;
  // Beside him, never over him.
  const clear = width / 2 + side * his * 0.54;
  return {
    x: kept(side > 0 ? Math.max(x, clear) : Math.min(x, clear - wide)),
    y: height * (0.15 + (0.36 * row) / rows),
  };
};
