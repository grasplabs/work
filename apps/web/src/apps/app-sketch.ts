// The sketch the Orb draws on the New app canvas: a small App drawn by
// hand, stroke by stroke, in the order a person would draw it: the window,
// its title bar, a title, a list, a bar chart and a button. Pure geometry
// and time, no DOM: the canvas (app-blueprint-canvas.tsx) paints what this
// module says at each moment of the play.
//
// Each stroke is a centre line with a pen's wobble (a seeded generator, so
// every visit draws the same sketch), overshoot at its ends and a width that
// swells with the pen's pressure and tapers where it lifts. It is painted as
// a filled outline, the way a pen leaves ink, and drawn on by outlining only
// the part the pen has reached. Coordinates are the sketch's own units; the
// canvas shows the box `sketchBox` names, centred on the drawing.

/** A point in the sketch's box. */
export interface Point {
  x: number;
  y: number;
}

/**
 * How a stroke is inked: `ink` the theme's text colour at low strength,
 * `faint` lighter still (hatching, a subtitle), `accent` the one accent and
 * `marker` the accent as a broad, translucent fill.
 */
export type Ink = "ink" | "faint" | "accent" | "marker";

/** One stroke of the pen, on the play's timeline (ms). */
export interface Stroke {
  points: Point[];
  /** Arc length at each point. */
  along: number[];
  length: number;
  width: number;
  ink: Ink;
  /** Which part of the App it draws, counted from 0 in drawing order. */
  part: number;
  start: number;
  end: number;
}

// A small seeded generator (Park and Miller's): the same sketch on every visit.
const seeded = (seed: number) => {
  let state = seed % 2_147_483_647;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return (state - 1) / 2_147_483_646;
  };
};

type Random = ReturnType<typeof seeded>;

const between = (random: Random, low: number, high: number) =>
  low + (high - low) * random();

/** Evenly spaced points along a polyline, `step` apart. */
const resample = (points: Point[], step: number): Point[] => {
  const out: Point[] = [];
  const [first] = points;
  if (first === undefined) {
    return out;
  }
  out.push(first);
  let carried = 0;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    if (from === undefined || to === undefined) {
      continue;
    }
    const span = Math.hypot(to.x - from.x, to.y - from.y);
    let at = step - carried;
    while (at <= span) {
      const share = at / span;
      out.push({
        x: from.x + (to.x - from.x) * share,
        y: from.y + (to.y - from.y) * share,
      });
      at += step;
    }
    carried = span - (at - step);
  }
  const last = points.at(-1);
  const tail = out.at(-1);
  if (
    last !== undefined &&
    tail !== undefined &&
    Math.hypot(last.x - tail.x, last.y - tail.y) > step / 4
  ) {
    out.push(last);
  }
  return out;
};

/**
 * A hand's wobble on a centre line: a slow sideways drift of two waves with
 * their own phase, fading to nothing at the ends so corners still meet.
 */
const wobble = (points: Point[], random: Random, amount: number): Point[] => {
  const phaseA = between(random, 0, Math.PI * 2);
  const phaseB = between(random, 0, Math.PI * 2);
  const count = points.length;
  return points.map((point, index) => {
    const before = points[Math.max(0, index - 1)] ?? point;
    const after = points[Math.min(count - 1, index + 1)] ?? point;
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const norm = Math.hypot(dx, dy) || 1;
    const share = count < 2 ? 0 : index / (count - 1);
    const fade = Math.sin(Math.PI * share);
    const drift =
      amount *
      fade *
      (0.7 * Math.sin(phaseA + share * Math.PI * 2.1) +
        0.3 * Math.sin(phaseB + share * Math.PI * 5.3));
    return {
      x: point.x - (dy / norm) * drift,
      y: point.y + (dx / norm) * drift,
    };
  });
};

/**
 * A straight line as a hand draws it: a little long at both ends (the
 * overshoot past a corner), bowed slightly, with a hand's wobble.
 */
const line = (
  random: Random,
  from: Point,
  to: Point,
  overshoot = 3
): Point[] => {
  const span = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const ux = (to.x - from.x) / span;
  const uy = (to.y - from.y) / span;
  const head = overshoot * between(random, 0.4, 1.1);
  const tail = overshoot * between(random, 0.6, 1.4);
  const start = { x: from.x - ux * head, y: from.y - uy * head };
  const end = { x: to.x + ux * tail, y: to.y + uy * tail };
  const bow = between(random, -1, 1) * Math.min(2.4, span * 0.012);
  const bent: Point[] = [];
  for (let step = 0; step <= 12; step += 1) {
    const share = step / 12;
    const lift = bow * Math.sin(Math.PI * share);
    bent.push({
      x: start.x + (end.x - start.x) * share - uy * lift,
      y: start.y + (end.y - start.y) * share + ux * lift,
    });
  }
  return wobble(resample(bent, 1.5), random, Math.min(0.9, span * 0.006));
};

/**
 * A polyline with its corners rounded by `radius`, drawn in one stroke: a
 * bar's outline, a button's.
 */
const rounded = (random: Random, corners: Point[], radius: number): Point[] => {
  const out: Point[] = [];
  const count = corners.length;
  for (const [index, corner] of corners.entries()) {
    const before = corners[index - 1];
    const after = corners[index + 1];
    if (before === undefined || after === undefined || index === count - 1) {
      out.push(corner);
      continue;
    }
    const inLength = Math.hypot(corner.x - before.x, corner.y - before.y);
    const outLength = Math.hypot(after.x - corner.x, after.y - corner.y);
    const cut = Math.min(radius, inLength / 2, outLength / 2);
    const entry = {
      x: corner.x - ((corner.x - before.x) / inLength) * cut,
      y: corner.y - ((corner.y - before.y) / inLength) * cut,
    };
    const exit = {
      x: corner.x + ((after.x - corner.x) / outLength) * cut,
      y: corner.y + ((after.y - corner.y) / outLength) * cut,
    };
    for (let step = 0; step <= 6; step += 1) {
      const share = step / 6;
      const a = 1 - share;
      out.push({
        x: a * a * entry.x + 2 * a * share * corner.x + share * share * exit.x,
        y: a * a * entry.y + 2 * a * share * corner.y + share * share * exit.y,
      });
    }
  }
  return wobble(resample(out, 1.5), random, 0.5);
};

/**
 * A small circle drawn by hand: a little more than once round, its radius
 * drifting, so the ends pass each other rather than meet.
 */
const loop = (random: Random, centre: Point, radius: number): Point[] => {
  const from = between(random, -2.6, -1.9);
  const turn = Math.PI * 2 + between(random, 0.35, 0.7);
  const squash = between(random, 0.9, 1.05);
  const points: Point[] = [];
  const steps = Math.max(18, Math.round(radius * 5));
  for (let step = 0; step <= steps; step += 1) {
    const share = step / steps;
    const angle = from + turn * share;
    const swell = radius * (1 + 0.1 * share + 0.04 * Math.sin(share * 9));
    points.push({
      x: centre.x + Math.cos(angle) * swell,
      y: centre.y + Math.sin(angle) * swell * squash,
    });
  }
  return resample(points, 1.2);
};

/**
 * A word in joined-up handwriting, read as writing but saying nothing: a run
 * of loops whose height changes from letter to letter, rising out of a lead-in
 * and trailing off.
 */
const scribble = (
  random: Random,
  from: Point,
  width: number,
  height: number
): Point[] => {
  const letters = Math.max(3, Math.round(width / (height * 0.95)));
  const points: Point[] = [];
  const pitch = width / letters;
  let { x } = from;
  points.push({ x: x - pitch * 0.5, y: from.y + height * 0.05 });
  for (let letter = 0; letter < letters; letter += 1) {
    const tall = random() < 0.22 ? between(random, 1.7, 2.1) : 1;
    const rise = height * 0.5 * tall * between(random, 0.8, 1.1);
    const lean = pitch * 0.18;
    const steps = 14;
    for (let step = 1; step <= steps; step += 1) {
      const share = step / steps;
      const angle = share * Math.PI * 2;
      points.push({
        x:
          x +
          pitch * share -
          Math.sin(angle) * pitch * 0.27 +
          lean * (1 - Math.cos(angle)) * 0.5,
        y: from.y - (1 - Math.cos(angle)) * 0.5 * rise * 2,
      });
    }
    x += pitch;
  }
  points.push({ x: x + pitch * 0.4, y: from.y - height * 0.15 });
  return wobble(resample(points, 1.1), random, 0.4);
};

/** A short tick, as a hand marks a box done. */
const tick = (random: Random, at: Point, size: number): Point[] =>
  wobble(
    resample(
      [
        { x: at.x - size * 0.55, y: at.y - size * 0.05 },
        { x: at.x - size * 0.2, y: at.y + size * 0.36 },
        { x: at.x - size * 0.08, y: at.y + size * 0.3 },
        { x: at.x + size * 0.62, y: at.y - size * 0.62 },
      ],
      1
    ),
    random,
    0.3
  );

// --- The drawing ------------------------------------------------------------

/** The window's corners: everything else is placed inside them. */
const left = 46;
const right = 352;
const top = 52;
const bottom = 266;

interface Draft {
  points: Point[];
  width: number;
  ink: Ink;
  /** Which part of the App it draws: the window, its title bar, … */
  part: number;
}

const draft = (): Draft[] => {
  const random = seeded(20_261_213);
  const strokes: Draft[] = [];
  let part = 0;
  const add = (points: Point[], width: number, ink: Ink) => {
    strokes.push({ points, width, ink, part });
  };
  const pen = 2.3;
  // The window: top, right side, bottom, left side, each long past its corner.
  add(
    line(random, { x: left, y: top }, { x: right, y: top + 1 }, 6),
    pen,
    "ink"
  );
  add(
    line(random, { x: right, y: top - 1 }, { x: right + 1, y: bottom }, 6),
    pen,
    "ink"
  );
  add(
    line(random, { x: right + 1, y: bottom }, { x: left, y: bottom - 1 }, 6),
    pen,
    "ink"
  );
  add(
    line(random, { x: left, y: bottom + 1 }, { x: left - 1, y: top }, 6),
    pen,
    "ink"
  );
  part += 1;
  // The title bar's three dots, in the corner the window ends at, and the
  // bar under them.
  for (const [index, dot] of [0, 1, 2].entries()) {
    add(
      loop(random, { x: left + 15 + dot * 13, y: top + 13 }, 3.2),
      1.5,
      index === 0 ? "accent" : "ink"
    );
  }
  add(
    line(random, { x: left, y: top + 26 }, { x: right, y: top + 27 }, 2),
    1.6,
    "ink"
  );
  part += 1;
  // The App's title and a lighter line under it.
  add(scribble(random, { x: left + 26, y: top + 58 }, 80, 8), 2, "ink");
  add(
    line(
      random,
      { x: left + 22, y: top + 75 },
      { x: left + 108, y: top + 75 },
      2
    ),
    1.5,
    "faint"
  );
  part += 1;
  // A list: a box and a line per row, the first ticked.
  const rows = [0, 1, 2].map((row) => top + 106 + row * 30);
  const lengths = [96, 74, 104];
  for (const [row, y] of rows.entries()) {
    add(loop(random, { x: left + 28, y }, 4.6), 1.6, "ink");
    if (row === 0) {
      add(tick(random, { x: left + 29, y: y - 1 }, 9), 2.1, "accent");
    }
    add(
      line(
        random,
        { x: left + 42, y },
        {
          x: left + 42 + (lengths[row] ?? 80),
          y: y + between(random, -0.6, 0.6),
        },
        1.5
      ),
      1.9,
      "ink"
    );
  }
  part += 1;
  // A bar chart: its axes, three bars, two hatched and the last in the accent.
  const base = top + 160;
  const chartLeft = left + 190;
  add(
    line(random, { x: chartLeft, y: top + 84 }, { x: chartLeft, y: base }, 3),
    1.7,
    "ink"
  );
  add(
    line(random, { x: chartLeft, y: base }, { x: chartLeft + 104, y: base }, 4),
    1.7,
    "ink"
  );
  const heights = [36, 54, 72];
  for (const [bar, height] of heights.entries()) {
    const x = chartLeft + 14 + bar * 30;
    const barTop = base - height;
    add(
      rounded(
        random,
        [
          { x, y: base + 0.5 },
          { x, y: barTop },
          { x: x + 16, y: barTop },
          { x: x + 16, y: base + 0.5 },
        ],
        2.6
      ),
      1.7,
      "ink"
    );
    if (bar === heights.length - 1) {
      add(
        line(random, { x: x + 8, y: base - 3 }, { x: x + 8, y: barTop + 4 }, 0),
        12,
        "marker"
      );
    } else {
      // Hatched in one quick zigzag, down the bar and back.
      const zigzag: Point[] = [];
      for (let hatch = barTop + 6; hatch < base - 3; hatch += 5) {
        zigzag.push(
          { x: x + 2.5, y: Math.min(base - 2, hatch + 3.5) },
          { x: x + 13.5, y: hatch }
        );
      }
      add(rounded(random, zigzag, 1), 1.1, "faint");
    }
  }
  part += 1;
  // The button: filled with the accent, then outlined.
  const buttonLeft = right - 82;
  const buttonTop = bottom - 34;
  add(
    line(
      random,
      { x: buttonLeft + 7, y: buttonTop + 9.5 },
      { x: buttonLeft + 57, y: buttonTop + 9.5 },
      0
    ),
    14,
    "marker"
  );
  add(
    rounded(
      random,
      [
        { x: buttonLeft + 18, y: buttonTop - 0.5 },
        { x: buttonLeft + 64, y: buttonTop },
        { x: buttonLeft + 64, y: buttonTop + 19 },
        { x: buttonLeft, y: buttonTop + 19.5 },
        { x: buttonLeft, y: buttonTop },
        { x: buttonLeft + 24, y: buttonTop - 0.5 },
      ],
      7
    ),
    1.9,
    "accent"
  );
  return strokes;
};

// --- The play ---------------------------------------------------------------
//
// The play's timeline, in ms from when the canvas has come into view and
// held still (app-blueprint-canvas.tsx):
//
// - 0 to 700: the Orb arrives, fading in as it grows from 85% and drifts
//   down onto the sheet, slowing as it lands.
// - 700 to 1000: it rests, looking at where it will start, and sets off
//   just before the pen does.
// - 1000 to 5800: it draws the App part by part: the window, its title bar,
//   the title, the list, the chart and the button. Each stroke speeds up
//   and settles as a hand's movement does; one that starts where the last
//   ended begins while the last is still settling, so a part flows as one
//   gesture; between parts the pen lifts and rests.
// - 5800 to 6000: the pen lifts off the finished sketch.
// - 6000 to 6900: the Orb glides to its rest beside it, and holds there.

/** How long the Orb takes to arrive. */
const arriveMs = 700;
/** When the first stroke starts: the Orb has arrived and rested by then. */
const firstStrokeMs = 1000;
/** When the last stroke is done: the drawing's pace is fitted to it. */
const lastStrokeMs = 5800;
/** After the last stroke, how long the pen rests before the Orb moves off. */
const liftMs = 200;
/** How long the Orb glides to its rest. */
const settleMs = 900;

/**
 * How a hand moves from rest to rest (the minimum-jerk profile): it
 * speeds up gently, travels, and settles with no jolt at either end.
 */
const ease = (share: number) => {
  const time = Math.min(1, Math.max(0, share));
  return time * time * time * (10 + time * (6 * time - 15));
};

/** Fast at first, settling at the end: an arrival. */
const easeOut = (share: number) =>
  1 - (1 - Math.min(1, Math.max(0, share))) ** 3;

const lengthsOf = (points: Point[]) => {
  const along = [0];
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    along.push(
      (along[index - 1] ?? 0) +
        (from === undefined || to === undefined
          ? 0
          : Math.hypot(to.x - from.x, to.y - from.y))
    );
  }
  return along;
};

const apart = (from: Point, to: Point) =>
  Math.hypot(to.x - from.x, to.y - from.y);

/**
 * How long a stroke takes before the drawing is fitted to its time: longer
 * for a longer line, but less than in proportion, as a hand moves faster
 * over a long one than round a dot.
 */
const strokeMs = (length: number) => 70 + 14 * Math.sqrt(length) + 0.9 * length;

/** How near the next stroke must start to the last one's end to flow on from it. */
const joined = 24;

const timed = (drafts: Draft[]): Stroke[] => {
  let previous: Stroke | undefined;
  const paced = drafts.map(({ points, width, ink, part }) => {
    const along = lengthsOf(points);
    const length = along.at(-1) ?? 0;
    const duration = strokeMs(length);
    const [first] = points;
    let start = firstStrokeMs;
    const last = previous?.points.at(-1);
    if (previous !== undefined && last !== undefined && first !== undefined) {
      const away = apart(last, first);
      if (part !== previous.part) {
        // A new part: the pen lifts, rests and travels to it.
        start = previous.end + 220 + away * 1.6;
      } else if (away < joined) {
        // Where the last stroke ended: it flows on as that one settles.
        start =
          previous.end -
          0.3 * Math.min(previous.end - previous.start, duration);
      } else {
        // The pen lifts and travels, longer for a longer way.
        start = previous.end + 60 + away * 1.2;
      }
    }
    const stroke = {
      points,
      along,
      length,
      width,
      ink,
      part,
      start,
      end: start + duration,
    };
    previous = stroke;
    return stroke;
  });
  // The pen's rhythm, fitted to the time the drawing has.
  const pace =
    (lastStrokeMs - firstStrokeMs) /
    ((paced.at(-1)?.end ?? lastStrokeMs) - firstStrokeMs);
  return paced.map((stroke) => ({
    ...stroke,
    start: firstStrokeMs + (stroke.start - firstStrokeMs) * pace,
    end: firstStrokeMs + (stroke.end - firstStrokeMs) * pace,
  }));
};

/** Every stroke of the sketch, in the order the pen draws them. */
export const sketchStrokes: readonly Stroke[] = timed(draft());

const lastStroke = sketchStrokes.at(-1);

/** When the pen has lifted off the finished sketch. */
const drawingEnds = (lastStroke?.end ?? 0) + liftMs;

/** How long the whole play runs, ms: the Orb arrives, draws and comes to rest. */
export const sketchMs = drawingEnds + settleMs;

/** Where the Orb rests beside the finished sketch: its centre, in the sketch's box. */
const orbRest: Point = { x: 418, y: 222 };

/** How wide the Orb's box is, in the sketch's units. */
export const orbSize = 82;

/**
 * The middle of the drawing's ink: the box the canvas shows is centred on
 * it, so the drawing sits on the canvas's middle and the Orb, beside it,
 * never shifts it.
 */
const inkMiddle: Point = (() => {
  const points = sketchStrokes.flatMap((stroke) => stroke.points);
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
})();

/**
 * The box the canvas shows, in the sketch's units: 544 × 300 (its frame's
 * aspect ratio and the Orb's share of its width in app-blueprint-canvas.tsx
 * follow these numbers), centred on the drawing and wide enough on both
 * sides for the Orb resting at its lower right.
 */
export const sketchBox = {
  x: inkMiddle.x - 272,
  y: inkMiddle.y - 150,
  width: 544,
  height: 300,
} as const;

/** Where the Orb looks once the sketch is done: the sketch's middle. */
export const sketchMiddle: Point = {
  x: (left + right) / 2,
  y: (top + bottom) / 2,
};

/** The middle of each part of the sketch, where the Orb looks while it draws that part. */
export const partMiddles: readonly Point[] = Array.from(
  { length: (lastStroke?.part ?? 0) + 1 },
  (_, part) => {
    const points = sketchStrokes
      .filter((stroke) => stroke.part === part)
      .flatMap((stroke) => stroke.points);
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    return {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
  }
);

/**
 * The part the pen is drawing or heading for at `ms`; once the drawing is
 * done, one past the last part.
 */
export const partAt = (ms: number): number =>
  sketchStrokes.find((stroke) => ms < stroke.end)?.part ?? partMiddles.length;

// The Orb holds the pen at its lower left: its centre is up and to the
// right of the pen's tip, so it leads every line it draws.
const hold = { x: 20, y: -24 };

/** The point `distance` along a stroke. */
const pointAlong = (stroke: Stroke, distance: number): Point => {
  const { points, along } = stroke;
  const index = along.findIndex((each) => each >= distance);
  if (index <= 0) {
    return points[index === 0 ? 0 : points.length - 1] ?? { x: 0, y: 0 };
  }
  const from = points[index - 1] ?? { x: 0, y: 0 };
  const to = points[index] ?? from;
  const low = along[index - 1] ?? 0;
  const span = (along[index] ?? low) - low || 1;
  const share = (distance - low) / span;
  return {
    x: from.x + (to.x - from.x) * share,
    y: from.y + (to.y - from.y) * share,
  };
};

/** How much of a stroke is drawn at `ms`, 0 to 1. */
export const drawnShare = (stroke: Stroke, ms: number): number => {
  if (ms <= stroke.start) {
    return 0;
  }
  if (ms >= stroke.end) {
    return 1;
  }
  return ease((ms - stroke.start) / (stroke.end - stroke.start));
};

const firstPoint = sketchStrokes[0]?.points[0] ?? { x: 0, y: 0 };
const orbStart: Point = { x: firstPoint.x + hold.x, y: firstPoint.y + hold.y };

const toward = (from: Point, to: Point, share: number): Point => ({
  x: from.x + (to.x - from.x) * share,
  y: from.y + (to.y - from.y) * share,
});

const tipOn = (stroke: Stroke, ms: number) =>
  pointAlong(stroke, drawnShare(stroke, ms) * stroke.length);

/**
 * Where the pen's tip is at `ms`: on a stroke, passing from one stroke to
 * the next that flows on from it, or travelling between two.
 */
const tipAt = (ms: number): Point => {
  const index = sketchStrokes.findIndex((stroke) => ms < stroke.end);
  const stroke = sketchStrokes[index];
  if (stroke === undefined) {
    return lastStroke?.points.at(-1) ?? firstPoint;
  }
  const before = sketchStrokes[index - 1];
  if (ms < stroke.start) {
    const from = before?.points.at(-1) ?? firstPoint;
    const to = stroke.points[0] ?? from;
    const leftAt = before?.end ?? 0;
    return toward(
      from,
      to,
      ease((ms - leftAt) / Math.max(1, stroke.start - leftAt))
    );
  }
  const here = tipOn(stroke, ms);
  const next = sketchStrokes[index + 1];
  if (next === undefined || ms <= next.start) {
    return here;
  }
  // The next stroke has begun as this one settles: the pen passes to it.
  return toward(
    here,
    tipOn(next, ms),
    ease((ms - next.start) / Math.max(1, stroke.end - next.start))
  );
};

const orbOnPen = (ms: number): Point => {
  const tip = tipAt(ms);
  return { x: tip.x + hold.x, y: tip.y + hold.y };
};

/** How far above its first place the Orb starts its arrival, in the sketch's units. */
const arriveDrop = 14;

/** How far either side of a moment the Orb's flight looks along the pen's way. */
const followMs = 220;

/**
 * Where the Orb would be at `ms` following the pen: the pen's way around
 * that moment, a little before and after, weighted to its middle. Its hand
 * moves as the pen does with the wobble, the scribbles and the lifts
 * smoothed out, and it eases into each change of pace rather than jerking.
 */
const following = (ms: number): Point => {
  const step = 20;
  let x = 0;
  let y = 0;
  let total = 0;
  for (let offset = -followMs; offset <= followMs; offset += step) {
    const weight = 0.5 + 0.5 * Math.cos((Math.PI * offset) / (followMs + step));
    const at = Math.max(firstStrokeMs, Math.min(drawingEnds, ms + offset));
    const point = orbOnPen(at);
    x += point.x * weight;
    y += point.y * weight;
    total += weight;
  }
  return { x: x / total, y: y / total };
};

/**
 * Where the Orb's centre is at `ms`. It arrives from a little above where
 * the pen starts, rests, follows the pen (following), then glides to its
 * rest beside the sketch.
 */
export const orbAt = (ms: number): Point => {
  if (ms >= sketchMs) {
    return orbRest;
  }
  if (ms <= arriveMs) {
    return {
      x: orbStart.x,
      y: orbStart.y - arriveDrop * (1 - easeOut(ms / arriveMs)),
    };
  }
  const flight = following(ms);
  if (ms <= drawingEnds) {
    return flight;
  }
  return toward(flight, orbRest, ease((ms - drawingEnds) / settleMs));
};

/** How the Orb shows at `ms` as it arrives: its opacity and scale, 0 to 1. */
export const orbShown = (ms: number): { opacity: number; scale: number } => {
  const share = easeOut(ms / arriveMs);
  return { opacity: share, scale: 0.85 + 0.15 * share };
};

// --- Ink ----------------------------------------------------------------

const fixed = (value: number) => Math.round(value * 100) / 100;

/**
 * A stroke's ink as an SVG path, drawn `share` of the way (0 to 1): its
 * outline, swelling with the pen's pressure and tapering where it lands and
 * lifts. An empty path while nothing of it is drawn.
 */
export const strokeInk = (stroke: Stroke, share = 1): string => {
  const reach = stroke.length * share;
  if (reach <= 0.01 || stroke.points.length < 2) {
    return "";
  }
  const centre: Point[] = [];
  const along: number[] = [];
  for (const [index, point] of stroke.points.entries()) {
    const at = stroke.along[index] ?? 0;
    if (at > reach) {
      centre.push(pointAlong(stroke, reach));
      along.push(reach);
      break;
    }
    centre.push(point);
    along.push(at);
  }
  if (centre.length < 2) {
    return "";
  }
  const { length, width } = stroke;
  // A marker's broad nib lands and lifts flat; a pen's point tapers.
  const flat = stroke.ink === "marker";
  const landing = flat ? 2 : Math.min(length * 0.3, width * 4 + 6);
  const lifting = flat ? 3 : Math.min(length * 0.45, width * 7 + 10);
  // The pen presses a little harder through the middle of a long line.
  const sides = centre.map((point, index) => {
    const at = along[index] ?? 0;
    const swell = Math.min(1, at / landing) ** 0.55;
    const lift = Math.min(1, (length - at) / lifting) ** 0.7;
    const press = 0.92 + 0.08 * Math.sin((at / length) * Math.PI);
    const half =
      (width / 2) *
      ((flat ? 0.75 : 0.28) + (flat ? 0.25 : 0.72) * swell * lift) *
      press;
    const before = centre[Math.max(0, index - 2)] ?? point;
    const after = centre[Math.min(centre.length - 1, index + 2)] ?? point;
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const norm = Math.hypot(dx, dy) || 1;
    return {
      left: {
        x: point.x - (dy / norm) * half,
        y: point.y + (dx / norm) * half,
      },
      right: {
        x: point.x + (dy / norm) * half,
        y: point.y - (dx / norm) * half,
      },
      point,
      half,
      dx: dx / norm,
      dy: dy / norm,
    };
  });
  const head = sides.at(-1);
  const [tail] = sides;
  if (head === undefined || tail === undefined) {
    return "";
  }
  // Round ends: half a circle round the tip and round the start.
  const cap = (side: typeof head, forward: number): Point[] =>
    [1, 2, 3, 4, 5].map((step) => {
      const angle = (step / 6) * Math.PI;
      const ahead = Math.sin(angle) * side.half * forward;
      const across = Math.cos(angle) * side.half;
      return {
        x: side.point.x + side.dx * ahead - side.dy * across,
        y: side.point.y + side.dy * ahead + side.dx * across,
      };
    });
  const outline = [
    ...sides.map((side) => side.left),
    ...cap(head, 1),
    ...sides.toReversed().map((side) => side.right),
    ...cap(tail, -1).toReversed(),
  ];
  const [start] = outline;
  if (start === undefined) {
    return "";
  }
  const parts = [`M${fixed(start.x)} ${fixed(start.y)}Q`];
  for (const [index, point] of outline.entries()) {
    const next = outline[(index + 1) % outline.length] ?? point;
    parts.push(
      `${fixed(point.x)} ${fixed(point.y)} ${fixed((point.x + next.x) / 2)} ${fixed((point.y + next.y) / 2)}`
    );
  }
  return `${parts.join(" ")}Z`;
};
