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

/** Lower than this, as on a phone on its side, the card stands higher, so what there is to press has room under it. */
const LOW = 576;

/** How large the card before them is. */
export const cardSize = ({ width, height }: Span) =>
  width < NARROW
    ? { width: Math.min(330, width - 40), height: Math.min(320, height * 0.4) }
    : {
        width: Math.min(330, (width - 100) / 3),
        height: Math.min(330, height * 0.44),
      };

/** The middle of the card before them, from the top. */
export const nowY = ({ width, height }: Span) => {
  if (height < LOW) {
    return height * 0.48;
  }
  return height * (width < NARROW ? 0.555 : 0.575);
};

/** A phone on its side: neither under nor beside each other is there room for their names, so they lie two by two. */
const sideways = ({ width, height }: Span) =>
  width >= 520 && height < (width < NARROW ? LOW : 440);

/** Whether each lies flat once they choose between them: its light at the start, its name beside it. */
export const liesFlat = (span: Span): boolean =>
  span.width < NARROW || sideways(span);

/** Room for what there is to press under all of them. */
const pressed = (span: Span) => {
  if (sideways(span)) {
    return 60;
  }
  return span.width < NARROW ? 104 : 100;
};

/** How far from the top what there is to press stands. */
export const pressY = (span: Span, all: boolean): number => {
  const narrow = span.width < NARROW;
  return all
    ? span.height - pressed(span) + (liesFlat(span) ? 4 : 10)
    : nowY(span) +
        (cardSize(span).height * (narrow ? 1 : 1.1)) / 2 +
        (narrow ? 16 : 18);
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
  const { width, height } = cardSize(span);
  const narrow = span.width < NARROW;
  const low = pressed(span);
  if (sideways(span)) {
    const rows = Math.ceil(many / 2);
    const row = Math.floor(nth / 2);
    // Under what is asked there, on one line.
    const high = Math.min(96, (span.height - low - 72) / rows - 10);
    const half = Math.min(400, (span.width - 42) / 2);
    const alone = nth === many - 1 && nth % 2 === 0;
    return {
      x: alone ? 0 : (nth % 2 === 1 ? 1 : -1) * (half / 2 + 5),
      y: span.height - low - (rows - row) * (high + 10) + high / 2,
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
  const wide = Math.min(width, (span.width - 72 - (many - 1) * 16) / many);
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
    return span.height - pressed(span);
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
  const narrow = span.width < NARROW;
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
      const scale = narrow ? 1 : 1.1;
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
    const chosen = (mine === at ? 1.045 : 0.94) - (liesFlat(span) ? 0.04 : 0);
    return {
      ...spot,
      scale: spot.scale * (typeof mine === "number" ? chosen : 1),
      front: 6,
    };
  });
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
