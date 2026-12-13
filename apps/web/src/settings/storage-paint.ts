import type { StorageCategoryId } from "@grasp-os/shared/org-storage";
import { BAYER_MATRIX } from "@grasp-os/ui/lib/utils";

import { blockAt, matrixBlocks } from "./storage-layout.ts";
import type { MatrixBlock } from "./storage-layout.ts";

// Settings › Storage's dither, painted on a canvas at the screen's own
// pixels and filling it edge to edge: no room around it, the tray's
// rounded corners and rim (storage-matrix.tsx) clip and frame it. Its
// cells are one CSS pixel square (two screen pixels on a 2× screen), a
// whole number of screen pixels each, touching with no gap between them,
// so every cell is as sharp as the screen can draw it and the field reads
// as print rather than a grid. Each part of the storage is a run of
// columns in its ink (storage-layout.ts), filled by an ordered 8×8 Bayer
// dither: full cells and faint ones, airier toward the top and richer
// toward the bottom, over a slow field so the grain never repeats. A
// hairline one screen pixel wide, as tall as the tray, marks where each
// part begins; when nothing is stored (or ahead of the initial reveal),
// the empty background shows a whisper of the same grain. Each cell's
// strength belongs to where it stands and never changes, so the field
// reads as a texture rather than a bar. Nothing moves unless something
// happens, and only while it does:
//
// - showing counted data sweeps a reveal light across, left to right,
//   completing both its travel and its trail exit within Damsko's `open`
//   duration (300 ms);
// - pointing at a part (here or in the legend) brightens it and quiets the
//   rest, in Damsko's `hover` (150 ms).
//
// All durations are read from Damsko's CSS tokens (`MatrixDurations`),
// capped at 300 ms, and under reduced motion every change is drawn at
// once with no animation.

/** A colour's red, green and blue, 0 to 255. */
export type Rgb = readonly [number, number, number];

/** What the matrix paints with, read from the page's theme where it stands. */
export interface MatrixInks {
  parts: ReadonlyMap<StorageCategoryId, Rgb>;
  /** The empty background grain's dots. */
  grain: Rgb;
  /** The reveal light's ink. */
  scan: Rgb;
  /** Whether it stands on a dark card: faint dots and glows run a little stronger. */
  dark: boolean;
}

/** What the matrix shows: each part's bytes, in order. */
export interface MatrixData {
  parts: readonly { id: StorageCategoryId; bytes: number }[];
}

/** Motion lengths in milliseconds, read from Damsko's CSS duration tokens. */
export interface MatrixDurations {
  reveal: number;
  hover: number;
}

/** A cell's side, in CSS pixels: rounded to whole screen pixels, one at least. */
const cellCss = 1;
/** How strongly a part's cell prints where its dither leaves it off, on a light card and a dark one. */
const faintLight = 0.22;
const faintDark = 0.28;
/** How strongly the empty background grain prints, on a light card and a dark one. */
const emptyLight = 0.13;
const emptyDark = 0.12;
/** How much of the empty background grain prints. */
const emptyCover = 0.4;
/** How far behind the reveal light its trail stays lit, in CSS pixels. */
const trailPx = 84;
/** How strongly what the reveal light hasn't reached yet shows. */
const aheadDim = 0.45;

/** A slow field over the matrix, 0 to 1, that groups strong dots and faint ones. */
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

/** A dot's threshold on the 8×8 Bayer matrix, from 0 to 1: 64 steps, an even grain. */
const bayer8 = (x: number, y: number): number => {
  const fine = BAYER_MATRIX[y % 4]?.[x % 4] ?? 0;
  const coarse = bayer2[Math.floor(y / 4) % 2]?.[Math.floor(x / 4) % 2] ?? 0;
  return (fine * 4 + coarse + 0.5) / 64;
};

/** A slow field over a cell at `column` and `row`, its sides `side` CSS pixels: -0.5 to 0.5. */
const fieldAt = (column: number, row: number, side: number): number =>
  fieldOf((column * side) / 9, (row * side) / 7.2) - 0.5;

/**
 * Whether a part's cell at `column` and `row` of `rows` prints full rather
 * than faint: a third of them along the top, four in five along the
 * bottom, over a slow field, ordered by the Bayer matrix.
 */
const isFull = (
  column: number,
  row: number,
  rows: number,
  side: number
): boolean => {
  const depth = rows <= 1 ? 1 : row / (rows - 1);
  const level = 0.3 + 0.5 * depth ** 0.85 + 0.16 * fieldAt(column, row, side);
  return level > bayer8(column, row);
};

/** Whether the empty background grain prints at `column` and `row`: a whisper of the same dither. */
const isGrain = (column: number, row: number, side: number): boolean =>
  emptyCover + 0.2 * fieldAt(column, row, side) > bayer8(column, row);

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** A colour as one pixel of an ImageData's 32-bit view: its bytes red, green, blue, alpha, in memory order. */
const pixelOf = ([red, green, blue]: Rgb, alpha: number): number =>
  Math.round(clamp01(alpha) * 255) * 16_777_216 +
  blue * 65_536 +
  green * 256 +
  red;

const css = ([red, green, blue]: Rgb, alpha = 1): string =>
  `rgb(${red} ${green} ${blue} / ${alpha.toFixed(3)})`;

/** `from` towards `to`, `amount` of the way. */
const toward = (from: Rgb, to: Rgb, amount: number): Rgb => [
  Math.round(from[0] + (to[0] - from[0]) * amount),
  Math.round(from[1] + (to[1] - from[1]) * amount),
  Math.round(from[2] + (to[2] - from[2]) * amount),
];

/** A reveal light sweeping across the bar within `durations.reveal`. */
interface Reveal {
  startedAt: number;
  /** The parts ahead of the light: what was shown before it (none on initial reveal). */
  ahead: MatrixBlock[] | undefined;
}

/** How a column of the matrix looks (`#columnAt`). */
interface ColumnLook {
  /** The ink of the part standing there; none in the empty background grain. */
  ink: Rgb | undefined;
  /** How lit the reveal light's trail leaves it, 0 to 1. */
  lit: number;
  /** How strongly its part shows, 0 to 1. */
  shown: number;
}

/** The matrix on `canvas`: its parts, and every change to them, painted. */
export class StoragePaint {
  readonly #canvas: HTMLCanvasElement;
  readonly #durations: MatrixDurations;
  #reduced: boolean;
  #inks: MatrixInks;
  #height = 0;
  #ratio = 1;
  #columns = 0;
  #rows = 0;
  /** A cell's side, in screen pixels. */
  #cell = 1;
  /** The columns the reveal light leaves lit behind it. */
  #trail = 1;
  /** Which part cells print full, and where the empty grain prints, by `column * #rows + row`. */
  #full = new Uint8Array(0);
  #grain = new Uint8Array(0);
  /** The canvas's pixels, painted cell by cell, and their 32-bit view. */
  #image: ImageData | undefined;
  #pixels = new Uint32Array(0);
  #data: MatrixData | undefined;
  #blocks: MatrixBlock[] = [];
  #reveal: Reveal | undefined;
  #focus: StorageCategoryId | undefined;
  /** How lit each part is (0 to 1), and how quiet the rest are. */
  readonly #lit = new Map<StorageCategoryId, number>();
  #quiet = 0;
  #frame = 0;
  #paintedAt = 0;

  constructor(
    canvas: HTMLCanvasElement,
    inks: MatrixInks,
    durations: MatrixDurations,
    reduced: boolean
  ) {
    this.#canvas = canvas;
    this.#inks = inks;
    this.#durations = durations;
    this.#reduced = reduced;
  }

  /** Updates whether motion is reduced; when enabled, stops any running animation immediately. */
  setReduced(reduced: boolean): void {
    this.#reduced = reduced;
    if (reduced) {
      this.#reveal = undefined;
      this.#quiet = this.#focus === undefined ? 0 : 1;
      this.#lit.clear();
      if (this.#focus !== undefined) {
        this.#lit.set(this.#focus, 1);
      }
      this.#wake();
    }
  }

  /**
   * Sizes the matrix to `width` by `height` CSS pixels at `ratio` device
   * pixels each: cells from edge to edge, the last ones cut by the edge.
   */
  resize(width: number, height: number, ratio: number): void {
    this.#height = height;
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
    this.#trail = Math.max(6, Math.round((trailPx * ratio) / cell));
    if (
      columns !== this.#columns ||
      rows !== this.#rows ||
      cell !== this.#cell
    ) {
      this.#cell = cell;
      this.#columns = columns;
      this.#rows = rows;
      const side = cell / ratio;
      this.#full = new Uint8Array(columns * rows);
      this.#grain = new Uint8Array(columns * rows);
      for (let column = 0; column < columns; column += 1) {
        for (let row = 0; row < rows; row += 1) {
          const at = column * rows + row;
          this.#full[at] = isFull(column, row, rows, side) ? 1 : 0;
          this.#grain[at] = isGrain(column, row, side) ? 1 : 0;
        }
      }
      this.#reveal = undefined;
      this.#blocks = this.#laid();
    }
    this.#wake();
  }

  /** Paints with `inks`: the theme changed. */
  recolour(inks: MatrixInks): void {
    this.#inks = inks;
    this.#wake();
  }

  /** Shows `data`, revealed under a single light pass within `durations.reveal` (or at once under reduced motion). */
  show(data: MatrixData): void {
    const hadData = this.#data !== undefined;
    const was = this.#blocks;
    this.#data = data;
    this.#blocks = this.#laid();
    this.#reveal = this.#reduced
      ? undefined
      : {
          startedAt: performance.now(),
          ahead: hadData ? was : undefined,
        };
    this.#wake();
  }

  /** Brightens part `id` and quiets the rest; none, all as they are. */
  focus(id: StorageCategoryId | undefined): void {
    this.#focus = id;
    if (this.#reduced) {
      this.#quiet = id === undefined ? 0 : 1;
      this.#lit.clear();
      if (id !== undefined) {
        this.#lit.set(id, 1);
      }
    }
    this.#wake();
  }

  /** The part at `x` CSS pixels from the matrix's left, if one stands there. */
  partAt(x: number): StorageCategoryId | undefined {
    if (this.#columns === 0) {
      return undefined;
    }
    return blockAt(this.#blocks, (x * this.#ratio) / this.#cell)?.id;
  }

  /** Stops painting: the matrix left the page. */
  destroy(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** The blocks of the data shown, for the matrix's columns now. */
  #laid(): MatrixBlock[] {
    return this.#data === undefined
      ? []
      : matrixBlocks(this.#data.parts, this.#columns);
  }

  /**
   * How far across the reveal light is, in columns (from 0 to
   * `columns + trail`), finishing both travel and trail exit within
   * `durations.reveal`.
   */
  #frontAt(now: number): number | undefined {
    const reveal = this.#reveal;
    if (reveal === undefined) {
      return undefined;
    }
    const progress =
      (now - reveal.startedAt) / Math.max(1, this.#durations.reveal);
    if (progress >= 1) {
      this.#reveal = undefined;
      return undefined;
    }
    return progress * (this.#columns + this.#trail);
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

  /** Eases each part's light toward the pointer's, by `elapsed` ms; whether any still moves. */
  #ease(elapsed: number): boolean {
    if (this.#reduced) {
      return false;
    }
    const step =
      1 - Math.exp(-elapsed / (Math.max(1, this.#durations.hover) / 3));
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
    for (const { id } of this.#blocks) {
      this.#lit.set(
        id,
        settle(this.#lit.get(id) ?? 0, id === this.#focus ? 1 : 0)
      );
    }
    return moving;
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
    const front = this.#frontAt(now);
    const reveal = this.#reveal;
    const blocks = this.#blocks;
    // The cells and hairlines in screen pixels, the reveal light in CSS ones.
    context.setTransform(1, 0, 0, 1, 0, 0);
    this.#paintCells(context, blocks, front, reveal?.ahead);
    if (front === undefined || reveal === undefined) {
      this.#paintEdges(context, blocks, 0, this.#canvas.width, 1);
    } else {
      const frontX = front * this.#cell;
      this.#paintEdges(context, blocks, 0, frontX, 1);
      if (reveal.ahead !== undefined) {
        this.#paintEdges(
          context,
          reveal.ahead,
          frontX,
          this.#canvas.width,
          aheadDim
        );
      }
    }
    context.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
    if (front !== undefined) {
      this.#paintLight(context, front);
    }
    if (easing || this.#reveal !== undefined) {
      this.#wake();
    } else {
      this.#paintedAt = 0;
    }
  }

  /** How strongly part `id` shows, by the pointer: 1 as it is, more lit, or quieter. */
  #shown(id: StorageCategoryId): number {
    const lit = this.#lit.get(id) ?? 0;
    return 1 + 0.25 * lit - 0.62 * this.#quiet * (1 - lit);
  }

  /**
   * The hairline where each part begins, one screen pixel wide and as tall
   * as the tray, over the cells, between `fromX` and `toX` screen pixels,
   * at `strength`.
   */
  #paintEdges(
    context: CanvasRenderingContext2D,
    blocks: readonly MatrixBlock[],
    fromX: number,
    toX: number,
    strength: number
  ): void {
    if (toX <= fromX) {
      return;
    }
    const { dark } = this.#inks;
    const tall = this.#canvas.height;
    const lineAt = (column: number): number => Math.round(column) * this.#cell;
    context.save();
    context.beginPath();
    context.rect(fromX, 0, toX - fromX, tall);
    context.clip();
    let usedEnd = 0;
    let lastInk: Rgb | undefined;
    for (const block of blocks) {
      const ink = this.#inks.parts.get(block.id);
      if (ink === undefined || block.end - block.start < 0.01) {
        continue;
      }
      if (block.start > 0.01) {
        context.fillStyle = css(
          ink,
          clamp01((dark ? 0.9 : 0.8) * this.#shown(block.id) * strength)
        );
        context.fillRect(lineAt(block.start), 0, 1, tall);
      }
      usedEnd = block.end;
      lastInk = ink;
    }
    if (lastInk !== undefined && usedEnd < this.#columns - 0.5) {
      context.fillStyle = css(lastInk, (dark ? 0.75 : 0.65) * strength);
      context.fillRect(lineAt(usedEnd), 0, 1, tall);
    }
    context.restore();
  }

  /**
   * Every cell, edge to edge: of the part that stands in its column, or of
   * the empty background grain, written straight into the canvas's pixels.
   */
  #paintCells(
    context: CanvasRenderingContext2D,
    blocks: readonly MatrixBlock[],
    front: number | undefined,
    ahead: readonly MatrixBlock[] | undefined
  ): void {
    const { width } = this.#canvas;
    const { height } = this.#canvas;
    if (
      this.#image === undefined ||
      this.#image.width !== width ||
      this.#image.height !== height
    ) {
      this.#image = context.createImageData(width, height);
      this.#pixels = new Uint32Array(this.#image.data.buffer);
    }
    const pixels = this.#pixels;
    pixels.fill(0);
    const { scan, dark, grain: emptyInk } = this.#inks;
    const faint = dark ? faintDark : faintLight;
    const grainAlpha = dark ? emptyDark : emptyLight;
    const cell = this.#cell;
    const rows = this.#rows;
    const fulls = this.#full;
    const grains = this.#grain;
    const put = (column: number, row: number, colour: number): void => {
      if (colour === 0) {
        return;
      }
      const left = column * cell;
      const right = Math.min(width, left + cell);
      const bottom = Math.min(height, (row + 1) * cell);
      for (let y = row * cell; y < bottom; y += 1) {
        const at = y * width;
        for (let x = left; x < right; x += 1) {
          pixels[at + x] = colour;
        }
      }
    };
    for (let column = 0; column < this.#columns; column += 1) {
      const { ink, lit, shown } = this.#columnAt(column, blocks, front, ahead);
      if (ink === undefined) {
        const tint = lit > 0 ? toward(emptyInk, scan, lit) : emptyInk;
        const on = pixelOf(tint, grainAlpha + lit * 0.5);
        const off = lit > 0 ? pixelOf(tint, lit * 0.3) : 0;
        for (let row = 0; row < rows; row += 1) {
          put(column, row, grains[column * rows + row] === 1 ? on : off);
        }
        continue;
      }
      const tint = lit > 0 ? toward(ink, scan, lit * 0.75) : ink;
      const strong = pixelOf(tint, shown + lit * 0.6);
      const soft = pixelOf(tint, faint * shown + lit * 0.6);
      for (let row = 0; row < rows; row += 1) {
        put(column, row, fulls[column * rows + row] === 1 ? strong : soft);
      }
    }
    context.putImageData(this.#image, 0, 0);
  }

  /**
   * How `column` looks: the ink of the part standing there (none in the
   * empty background grain), how lit the reveal light's trail leaves it,
   * and how strongly it shows. Ahead of `front`, the previous blocks stand
   * dimmed by `aheadDim`.
   */
  #columnAt(
    column: number,
    blocks: readonly MatrixBlock[],
    front: number | undefined,
    ahead: readonly MatrixBlock[] | undefined
  ): ColumnLook {
    const middle = column + 0.5;
    const isAhead = front !== undefined && middle > front;
    const behind =
      front === undefined ? Number.POSITIVE_INFINITY : front - middle;
    const lit =
      behind >= 0 && behind < this.#trail ? (1 - behind / this.#trail) ** 2 : 0;
    let block: MatrixBlock | undefined;
    if (!isAhead) {
      block = blockAt(blocks, middle);
    } else if (ahead !== undefined) {
      block = blockAt(ahead, middle);
    }
    if (block === undefined) {
      return { ink: undefined, lit, shown: 1 };
    }
    return {
      ink: this.#inks.parts.get(block.id),
      lit,
      shown: this.#shown(block.id) * (isAhead ? aheadDim : 1),
    };
  }

  /** The reveal light at `front` columns across, and the glow it leaves behind it, in CSS pixels. */
  #paintLight(context: CanvasRenderingContext2D, front: number): void {
    const { scan, dark } = this.#inks;
    const ratio = this.#ratio;
    const x = Math.round(front * this.#cell) / ratio;
    const glowFrom = x - (this.#trail * this.#cell) / ratio;
    const glow = context.createLinearGradient(glowFrom, 0, x, 0);
    glow.addColorStop(0, css(scan, 0));
    glow.addColorStop(1, css(scan, dark ? 0.18 : 0.12));
    context.fillStyle = glow;
    context.fillRect(glowFrom, 0, x - glowFrom, this.#height);
    context.save();
    context.shadowColor = css(scan, 0.9);
    context.shadowBlur = 8;
    context.fillStyle = css(scan, dark ? 0.95 : 0.85);
    context.fillRect(x - 0.5, 0, 1, this.#height);
    context.restore();
  }
}
