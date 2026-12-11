import { BAYER_MATRIX } from "@grasp-os/ui/lib/utils";

import { rowsOf, spansOf, stackOf } from "./runs-dither-layout.ts";
import type { DayRuns, DaySpan, DayStack } from "./runs-dither-layout.ts";

// The Workflows page's week of runs, painted on a canvas at the screen's
// own pixels in the print of Settings › Storage's dither: cells one CSS
// pixel square (two screen pixels on a 2× screen), a whole number of
// screen pixels each, touching with no gap between them, so every cell is
// as sharp as the screen can draw it. Each day is a column of them
// (runs-dither-layout.ts) filled by an ordered 8×8 Bayer dither: full
// cells and faint ones over a slow field, so the grain never repeats and
// the column still reads as one shape. The runs that didn't fail rise
// from deep pine at the foot, through forest and emerald, to a lighter
// mint stipple near the top of the tallest; the failures are a crimson
// cap, one clear row above them. A day without runs is a quiet line of
// dots on the floor, so the week's rhythm reads unbroken. Each cell's ink
// belongs to where it stands and never changes. Nothing moves unless
// something happens, and only while it does:
//
// - the week arrives under a sweep, left to right, in Damsko's `arrive`
//   (600 ms), each column lifting into its ink as the edge passes;
// - pointing at a day, or focusing it, brightens its column and quiets
//   the rest, in Damsko's `hover` (150 ms).
//
// Under reduced motion every change is drawn at once.

/** A colour's red, green and blue, 0 to 255. */
export type Rgb = readonly [number, number, number];

/** What the chart paints with, read from the page's theme where it stands. */
export interface RunsInks {
  /** The runs that didn't fail, from a column's foot to the top of the tallest. */
  grown: readonly Rgb[];
  /** The failures' cap. */
  failed: Rgb;
  /** A day without runs: its line of dots. */
  rest: Rgb;
  /** Whether it stands on a dark card: faint cells run a little stronger. */
  dark: boolean;
}

/** Room left over the tallest column for its count, in CSS pixels (runs-dither-chart.tsx). */
export const headroomPx = 22;

/** A cell's side, in CSS pixels: rounded to whole screen pixels, one at least. */
const cellCss = 1;
/** A column's width as a share of its day's slot, and its least and most, in CSS pixels. */
const columnShare = 0.5;
const leastColumnPx = 10;
const mostColumnPx = 44;
/** How strongly a cell prints where its dither leaves it off, on a light card and a dark one. */
const faintLight = 0.2;
const faintDark = 0.26;
/** How strongly a quiet day's dots print, on a light card and a dark one. */
const restLight = 0.42;
const restDark = 0.48;

/** The week's arrival, left to right: Damsko's `arrive`. */
const revealMs = 600;
/** A column brightening under the pointer: Damsko's `hover`. */
const hoverMs = 150;
/** How far behind the sweep's edge a column takes to lift into its ink, in CSS pixels. */
const revealEdgePx = 56;

/** A slow field over the chart, 0 to 1, that groups strong cells and faint ones. */
const fieldOf = (x: number, y: number): number => {
  const broad = Math.sin(x * 0.23 + Math.sin(y * 0.7) * 1.3);
  const drift = Math.cos(x * 0.071 - y * 0.41 + 1.7);
  const fine = Math.sin(x * 0.53 + y * 1.9);
  return 0.5 + 0.5 * (0.45 * broad + 0.37 * drift + 0.18 * fine);
};

/** The 2×2 order the 4×4 matrix is laid out in to make the 8×8 one. */
const bayer2 = [
  [0, 2],
  [3, 1],
] as const;

/** A cell's threshold on the 8×8 Bayer matrix, from 0 to 1: 64 steps, an even grain. */
const bayer8 = (x: number, y: number): number => {
  const fine = BAYER_MATRIX[y % 4]?.[x % 4] ?? 0;
  const coarse = bayer2[Math.floor(y / 4) % 2]?.[Math.floor(x / 4) % 2] ?? 0;
  return (fine * 4 + coarse + 0.5) / 64;
};

/** The slow field over a cell at `column` and `row`, its sides `side` CSS pixels: -0.5 to 0.5. */
const fieldAt = (column: number, row: number, side: number): number =>
  fieldOf((column * side) / 9, (row * side) / 7.2) - 0.5;

/**
 * Whether a cell of the runs that didn't fail prints full rather than
 * faint, `height` of the way up the tallest column (0 to 1): nearly all
 * of them at the foot, a little over half at the top, over a slow field,
 * ordered by the Bayer matrix.
 */
const isGrown = (
  column: number,
  row: number,
  height: number,
  side: number
): boolean =>
  0.95 - 0.44 * height ** 1.2 + 0.12 * fieldAt(column, row, side) >
  bayer8(column, row);

/** Whether a cell of the failures' cap prints full: most of them, so the cap reads as one band. */
const isCap = (column: number, row: number, side: number): boolean =>
  0.84 + 0.1 * fieldAt(column, row, side) > bayer8(column, row);

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** A colour as one pixel of an ImageData's 32-bit view: its bytes red, green, blue, alpha, in memory order. */
const pixelOf = ([red, green, blue]: Rgb, alpha: number): number =>
  Math.round(clamp01(alpha) * 255) * 16_777_216 +
  blue * 65_536 +
  green * 256 +
  red;

const easeOut = (progress: number): number => 1 - (1 - progress) ** 3;

/** `from` towards `to`, `amount` of the way. */
const toward = (from: Rgb, to: Rgb, amount: number): Rgb => [
  Math.round(from[0] + (to[0] - from[0]) * amount),
  Math.round(from[1] + (to[1] - from[1]) * amount),
  Math.round(from[2] + (to[2] - from[2]) * amount),
];

/** The ink `height` of the way along `stops` (0 to 1), each stop as far from the next. */
const inkAlong = (stops: readonly Rgb[], height: number): Rgb => {
  const last = stops.length - 1;
  if (last <= 0) {
    return stops[0] ?? [0, 0, 0];
  }
  const along = clamp01(height) * last;
  const at = Math.min(last - 1, Math.floor(along));
  const from = stops[at] ?? stops[0] ?? [0, 0, 0];
  const to = stops[at + 1] ?? from;
  return toward(from, to, along - at);
};

/** The week on `canvas`: a column a day, and every change to them, painted. */
export class RunsDitherPaint {
  readonly #canvas: HTMLCanvasElement;
  #reduced = false;
  #inks: RunsInks;
  #ratio = 1;
  #columns = 0;
  #rows = 0;
  /** The screen's width in cells, a fraction where the canvas ends inside one. */
  #across = 0;
  /** A cell's side, in screen pixels. */
  #cell = 1;
  /** The most rows a column stands. */
  #tallest = 0;
  /** Which cells print full, for the runs that didn't fail and for the cap, by `column * #rows + row`. */
  #grown = new Uint8Array(0);
  #capped = new Uint8Array(0);
  /** The ink of each row of the runs that didn't fail, from the top. */
  #rowInks: Rgb[] = [];
  /** The canvas's pixels, painted cell by cell, and their 32-bit view. */
  #image: ImageData | undefined;
  #pixels = new Uint32Array(0);
  #days: readonly DayRuns[] = [];
  #spans: DaySpan[] = [];
  #stacks: DayStack[] = [];
  /** When the week arrived, while its sweep still runs. */
  #revealedAt: number | undefined;
  #shown = false;
  #focus: number | undefined;
  /** How lit each day is (0 to 1), and how quiet the rest are. */
  #lit: number[] = [];
  #quiet = 0;
  #frame = 0;
  #paintedAt = 0;

  constructor(canvas: HTMLCanvasElement, inks: RunsInks) {
    this.#canvas = canvas;
    this.#inks = inks;
  }

  /** Draws every change at once from now on (reduced motion), or moves again. */
  still(reduced: boolean): void {
    this.#reduced = reduced;
    if (reduced) {
      this.#revealedAt = undefined;
      this.#settle();
    }
    this.#wake();
  }

  /**
   * Sizes the chart to `width` by `height` CSS pixels at `ratio` device
   * pixels each: cells from edge to edge, the last ones cut by the edge.
   */
  resize(width: number, height: number, ratio: number): void {
    this.#ratio = ratio;
    const screenWidth = Math.max(1, Math.round(width * ratio));
    const screenHeight = Math.max(1, Math.round(height * ratio));
    this.#canvas.width = screenWidth;
    this.#canvas.height = screenHeight;
    this.#image = undefined;
    // A whole number of screen pixels square, so every cell lands on them.
    const cell = Math.max(1, Math.round(cellCss * ratio));
    const columns = Math.ceil(screenWidth / cell);
    const rows = Math.ceil(screenHeight / cell);
    this.#across = screenWidth / cell;
    this.#tallest = Math.max(
      0,
      Math.floor(((height - headroomPx) * ratio) / cell)
    );
    if (
      columns !== this.#columns ||
      rows !== this.#rows ||
      cell !== this.#cell
    ) {
      this.#cell = cell;
      this.#columns = columns;
      this.#rows = rows;
      const side = cell / ratio;
      this.#grown = new Uint8Array(columns * rows);
      this.#capped = new Uint8Array(columns * rows);
      for (let column = 0; column < columns; column += 1) {
        for (let row = 0; row < rows; row += 1) {
          const at = column * rows + row;
          this.#grown[at] = isGrown(column, row, this.#heightAt(row), side)
            ? 1
            : 0;
          this.#capped[at] = isCap(column, row, side) ? 1 : 0;
        }
      }
    }
    this.#rowInks = this.#inked();
    this.#lay();
    this.#wake();
  }

  /** Paints with `inks`: the theme changed. */
  recolour(inks: RunsInks): void {
    this.#inks = inks;
    this.#rowInks = this.#inked();
    this.#wake();
  }

  /** Shows `days`, in order: under the sweep the first time, at once after. */
  show(days: readonly DayRuns[]): void {
    this.#days = days;
    if (!this.#shown) {
      this.#shown = true;
      this.#revealedAt = this.#reduced ? undefined : performance.now();
    }
    this.#lay();
    this.#wake();
  }

  /** Brightens day `day` and quiets the rest; none, all as they are. */
  focus(day: number | undefined): void {
    this.#focus = day;
    if (this.#reduced) {
      this.#settle();
    }
    this.#wake();
  }

  /** Each day's light where the pointer leaves it, at once. */
  #settle(): void {
    this.#quiet = this.#focus === undefined ? 0 : 1;
    this.#lit = this.#days.map((_, at) => (at === this.#focus ? 1 : 0));
  }

  /** Stops painting: the chart left the page. */
  destroy(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** How far up the tallest column `row` stands (from the top), 0 at its foot to 1 at its top. */
  #heightAt(row: number): number {
    const up = this.#rows - 1 - row;
    return this.#tallest <= 1 ? 0 : clamp01(up / (this.#tallest - 1));
  }

  /** The ink of each row, for where it stands up the tallest column. */
  #inked(): Rgb[] {
    return Array.from({ length: this.#rows }, (_, row) =>
      inkAlong(this.#inks.grown, this.#heightAt(row))
    );
  }

  /** Where the days stand for the cells there are now. */
  #lay(): void {
    const most = Math.max(0, ...this.#days.map(({ runs }) => runs));
    const ratio = this.#ratio;
    const cell = this.#cell;
    this.#spans = spansOf(this.#days.length, this.#across, {
      share: columnShare,
      least: Math.max(1, Math.round((leastColumnPx * ratio) / cell)),
      most: Math.max(1, Math.round((mostColumnPx * ratio) / cell)),
    });
    this.#stacks = this.#days.map((day) => stackOf(day, most, this.#tallest));
    this.#lit = this.#days.map((_, at) => this.#lit[at] ?? 0);
  }

  #wake(): void {
    if (this.#frame !== 0) {
      return;
    }
    this.#frame = requestAnimationFrame((now) => {
      this.#frame = 0;
      this.#paint(now);
    });
  }

  /** Eases each day's light toward the pointer's, by `elapsed` ms; whether any still moves. */
  #ease(elapsed: number): boolean {
    if (this.#reduced) {
      return false;
    }
    const step = 1 - Math.exp(-elapsed / (hoverMs / 3));
    let moving = false;
    const settle = (from: number, to: number): number => {
      const next = from + (to - from) * step;
      if (Math.abs(to - next) < 0.01) {
        return to;
      }
      moving = true;
      return next;
    };
    this.#quiet = settle(this.#quiet, this.#focus === undefined ? 0 : 1);
    this.#lit = this.#lit.map((lit, at) =>
      settle(lit, at === this.#focus ? 1 : 0)
    );
    return moving;
  }

  /** How far the sweep's edge has come, in cells; undefined once it has passed. */
  #front(now: number): number | undefined {
    const revealedAt = this.#revealedAt;
    if (revealedAt === undefined) {
      return undefined;
    }
    const progress = clamp01((now - revealedAt) / revealMs);
    if (progress >= 1) {
      this.#revealedAt = undefined;
      return undefined;
    }
    return easeOut(progress) * (this.#across + this.#edge());
  }

  /** The sweep's soft edge, in cells. */
  #edge(): number {
    return Math.max(1, Math.round((revealEdgePx * this.#ratio) / this.#cell));
  }

  /** How strongly day `day` shows, by the pointer: 1 as it is, more lit, or quieter. */
  #strength(day: number): number {
    const lit = this.#lit[day] ?? 0;
    return 1 + 0.22 * lit - 0.5 * this.#quiet * (1 - lit);
  }

  #paint(now: number): void {
    const context = this.#canvas.getContext("2d");
    if (context === null || this.#columns === 0) {
      return;
    }
    const elapsed =
      this.#paintedAt === 0 ? 16 : Math.min(64, now - this.#paintedAt);
    this.#paintedAt = now;
    const easing = this.#ease(elapsed);
    const front = this.#front(now);
    this.#paintCells(context, front);
    if (easing || front !== undefined) {
      this.#wake();
    } else {
      this.#paintedAt = 0;
    }
  }

  /** Every day's cells, written straight into the canvas's pixels. */
  #paintCells(
    context: CanvasRenderingContext2D,
    front: number | undefined
  ): void {
    const { width, height } = this.#canvas;
    if (
      this.#image === undefined ||
      this.#image.width !== width ||
      this.#image.height !== height
    ) {
      this.#image = context.createImageData(width, height);
      this.#pixels = new Uint32Array(this.#image.data.buffer);
    }
    this.#pixels.fill(0);
    const edge = this.#edge();
    for (const [day, span] of this.#spans.entries()) {
      const stack = this.#stacks[day];
      if (stack === undefined) {
        continue;
      }
      const strength = this.#strength(day);
      for (
        let column = Math.max(0, span.start);
        column < Math.min(this.#columns, span.end);
        column += 1
      ) {
        // How far the sweep has lifted this column into its ink: all of it once the edge passed.
        const seen =
          front === undefined ? 1 : clamp01((front - column - 0.5) / edge);
        if (seen > 0) {
          this.#paintColumn(column, column - span.start, stack, strength, seen);
        }
      }
    }
    context.putImageData(this.#image, 0, 0);
  }

  /**
   * One column of a day's cells, `along` cells into its span, at
   * `strength`, `seen` of the way into its ink: a day without runs, a dot
   * every other cell along the floor.
   */
  #paintColumn(
    column: number,
    along: number,
    stack: DayStack,
    strength: number,
    seen: number
  ): void {
    const { failed, rest, dark, grown } = this.#inks;
    const rows = this.#rows;
    const tall = rowsOf(stack);
    if (tall === 0) {
      if (along % 2 === 0) {
        const dots = dark ? restDark : restLight;
        this.#put(column, rows - 1, pixelOf(rest, dots * strength * seen));
      }
      return;
    }
    const crest = grown.at(-1) ?? failed;
    const faint = dark ? faintDark : faintLight;
    const glow = 1 - seen;
    for (let up = 0; up < Math.min(tall, rows); up += 1) {
      const row = rows - 1 - up;
      const at = column * rows + row;
      const capped = up >= stack.body + stack.gap;
      if (!capped && up >= stack.body) {
        continue;
      }
      const ink = capped ? failed : (this.#rowInks[row] ?? crest);
      const full = (capped ? this.#capped[at] : this.#grown[at]) === 1;
      const tint = glow > 0 ? toward(ink, crest, glow * 0.6) : ink;
      this.#put(
        column,
        row,
        pixelOf(tint, (full ? strength : faint * strength) * seen)
      );
    }
  }

  /** Cell `column`, `row` in `colour`, every screen pixel of it. */
  #put(column: number, row: number, colour: number): void {
    const { width, height } = this.#canvas;
    const cell = this.#cell;
    const pixels = this.#pixels;
    const left = column * cell;
    const right = Math.min(width, left + cell);
    const bottom = Math.min(height, (row + 1) * cell);
    for (let y = row * cell; y < bottom; y += 1) {
      const at = y * width;
      for (let x = left; x < right; x += 1) {
        pixels[at + x] = colour;
      }
    }
  }
}
