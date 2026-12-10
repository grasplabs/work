import type { StorageCategoryId } from "@grasp-os/shared/org-storage";

import { blockAt, blocksBetween, matrixBlocks } from "./storage-layout.ts";
import type { MatrixBlock } from "./storage-layout.ts";

// Settings › Storage's dot matrix, painted on a canvas at the screen's own
// pixels: ten rows of dots, each part of the storage a run of columns in
// its ink (storage-layout.ts) over a faint wash of it, its edges hairlines
// and a divider where the next begins, then the room still free as quiet
// grey dots. Each dot's strength is its own and never changes (a hash of
// where it stands, over a slow field), so the matrix reads as a texture
// rather than a bar. Nothing moves unless something happens, and only
// while it does:
//
// - a scan sweeps a light across, left to right: a pass in Damsko's
//   `arrive` (600 ms) to reveal what was counted, and while a count is
//   still out, passes in its `work` (1.2 s) until it answers, then on to
//   the end at the reveal's pace, the new parts behind the light and the
//   old ones, dimmed, ahead of it;
// - pointing at a part (here or in the legend) brightens it and quiets the
//   rest, in Damsko's `hover` (150 ms);
// - clearing caches lets the part's clearable columns go, right to left,
//   each dot drifting up and fading; once core answers, the parts after it
//   close up in Damsko's `open` (300 ms).
//
// Under reduced motion every change is drawn at once.

/** A colour's red, green and blue, 0 to 255. */
export type Rgb = readonly [number, number, number];

/** What the matrix paints with, read from the page's theme where it stands. */
export interface MatrixInks {
  parts: ReadonlyMap<StorageCategoryId, Rgb>;
  /** The free room's dots. */
  free: Rgb;
  /** The scan's light. */
  scan: Rgb;
  /** Whether it stands on a dark card: washes and glows run a little stronger. */
  dark: boolean;
}

/** What the matrix shows: each part's bytes, in order, and what the matrix stands for. */
export interface MatrixData {
  parts: readonly { id: StorageCategoryId; bytes: number }[];
  capacity: number;
}

/** The rows of dots. */
export const matrixRows = 10;
/** A part's dot, and a free one, as a share of the column's pitch. */
const partDot = 0.6;
const freeDot = 0.32;
/** Room above and below the dots, in rows' pitches. */
const edgeRoom = 0.4;

/** A reveal's pass across: Damsko's `arrive`. */
const revealMs = 600;
/** A pass while a scan is still out: Damsko's `work`. */
const workMs = 1200;
/** Parts closing up where they now stand: Damsko's `open`. */
const settleMs = 300;
/** A part brightening under the pointer: Damsko's `hover`. */
const hoverMs = 150;
/** How long the clearable columns take to go, right to left, and each dot's own delay at most. */
const dissolveSpreadMs = 700;
const dissolveJitterMs = 250;
/** How long a dot drifts once it let go. */
const driftMs = 900;
/** The columns lit behind the scan's light. */
const trail = 9;
/** How strongly what the light hasn't reached yet shows, on its first pass. */
const aheadDim = 0.45;

/** A number from 0 up to 1 for each place on the matrix, always the same: the fraction of a fast-turning sine. */
const hashOf = (x: number, y: number, seed = 0): number => {
  const turned =
    Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719) * 43_758.5453;
  return turned - Math.floor(turned);
};

/** A slow field over the matrix, 0 to 1, that groups strong dots and faint ones. */
const fieldOf = (column: number, row: number): number => {
  const broad = Math.sin(column * 0.23 + Math.sin(row * 0.7) * 1.3);
  const drift = Math.cos(column * 0.071 - row * 0.41 + 1.7);
  const fine = Math.sin(column * 0.53 + row * 1.9);
  return 0.5 + 0.5 * (0.45 * broad + 0.37 * drift + 0.18 * fine);
};

/** How strong a part's dot at `column` and `row` prints: four steps, from faint to full. */
const strengthOf = (column: number, row: number): number => {
  const level = 0.55 * fieldOf(column, row) + 0.45 * hashOf(column, row);
  if (level > 0.74) {
    return 1;
  }
  if (level > 0.54) {
    return 0.66;
  }
  if (level > 0.36) {
    return 0.36;
  }
  return 0.16;
};

const easeOut = (progress: number): number => 1 - (1 - progress) ** 3;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

const css = ([red, green, blue]: Rgb, alpha = 1): string =>
  `rgb(${red} ${green} ${blue} / ${alpha.toFixed(3)})`;

/** `from` towards `to`, `amount` of the way. */
const toward = (from: Rgb, to: Rgb, amount: number): Rgb => [
  Math.round(from[0] + (to[0] - from[0]) * amount),
  Math.round(from[1] + (to[1] - from[1]) * amount),
  Math.round(from[2] + (to[2] - from[2]) * amount),
];

/** A scan's light: where it started, and once core answered, where it was. */
interface Scan {
  startedAt: number;
  /** When it was told to finish, and how far across it was then (0 to 1). */
  endedAt?: number;
  endedFrom?: number;
  /** The parts ahead of the light: what was shown before it (none: the free room). */
  ahead: MatrixBlock[] | undefined;
}

/** A part letting its clearable columns go. */
interface Dissolve {
  startedAt: number;
  id: StorageCategoryId;
  /** How many of its columns go, from its end. */
  columns: number;
  /** The dots already gone, by `column * matrixRows + row`. */
  gone: Set<number>;
}

/** A dot drifting up and fading. */
interface Mote {
  x: number;
  y: number;
  driftX: number;
  driftY: number;
  bornAt: number;
  size: number;
  alpha: number;
  ink: Rgb;
}

/** How a column of the matrix looks (`#columnAt`). */
interface ColumnLook {
  /** The ink of the part standing there; none in the free room. */
  ink: Rgb | undefined;
  /** How lit the scan's trail leaves it, 0 to 1. */
  lit: number;
  /** How strongly its part shows, 0 to 1. */
  shown: number;
  /** While its part is clearing, the column its dots let go from. */
  goesFrom: number | undefined;
}

/** The matrix on `canvas`: its parts, and every change to them, painted. */
export class StoragePaint {
  readonly #canvas: HTMLCanvasElement;
  readonly #reduced: boolean;
  #inks: MatrixInks;
  #width = 0;
  #height = 0;
  #ratio = 1;
  #columns = 0;
  #pitchX = 0;
  #pitchY = 0;
  #top = 0;
  #data: MatrixData | undefined;
  /** Where the parts stand, and where they moved from since `#movedAt`. */
  #blocks: MatrixBlock[] = [];
  #from: MatrixBlock[] | undefined;
  #movedAt = 0;
  #scan: Scan | undefined;
  #dissolve: Dissolve | undefined;
  #motes: Mote[] = [];
  #focus: StorageCategoryId | undefined;
  /** How lit each part is (0 to 1), and how quiet the rest are. */
  readonly #lit = new Map<StorageCategoryId, number>();
  #quiet = 0;
  #frame = 0;
  #paintedAt = 0;

  constructor(canvas: HTMLCanvasElement, inks: MatrixInks, reduced: boolean) {
    this.#canvas = canvas;
    this.#inks = inks;
    this.#reduced = reduced;
  }

  /** Sizes the matrix to `width` by `height` CSS pixels at `ratio` device pixels each. */
  resize(width: number, height: number, ratio: number): void {
    this.#width = width;
    this.#height = height;
    this.#ratio = ratio;
    this.#canvas.width = Math.round(width * ratio);
    this.#canvas.height = Math.round(height * ratio);
    this.#pitchY = height / (matrixRows + 2 * edgeRoom);
    this.#top = this.#pitchY * edgeRoom;
    const columns = Math.max(matrixRows, Math.floor(width / this.#pitchY));
    this.#pitchX = width / columns;
    if (columns !== this.#columns) {
      // Laid out anew for the columns there are now: whatever was on its
      // way was laid out for the others.
      this.#columns = columns;
      this.#from = undefined;
      this.#scan = undefined;
      this.#dissolve = undefined;
      this.#blocks = this.#laid();
    }
    this.#wake();
  }

  /** Paints with `inks`: the theme changed. */
  recolour(inks: MatrixInks): void {
    this.#inks = inks;
    this.#wake();
  }

  /**
   * Shows `data`: revealed under a pass of the light (the first time, and
   * as a scan's answer), or moved to at once from where the parts stood
   * (`settle`), as after clearing.
   */
  show(data: MatrixData, how: "reveal" | "settle"): void {
    const now = performance.now();
    const was = this.#standing(now);
    const hadData = this.#data !== undefined;
    this.#data = data;
    const next = this.#laid();
    if (this.#reduced) {
      this.#scan = undefined;
      this.#dissolve = undefined;
      this.#from = undefined;
      this.#blocks = next;
      this.#wake();
      return;
    }
    if (how === "reveal") {
      const scan = this.#scan;
      if (scan === undefined) {
        this.#scan = {
          startedAt: now,
          endedAt: now,
          endedFrom: 0,
          ahead: hadData ? was : undefined,
        };
      } else if (scan.endedAt === undefined) {
        scan.endedFrom = this.#across(now) ?? 0;
        scan.endedAt = now;
      }
      this.#from = undefined;
      this.#blocks = next;
      this.#wake();
      return;
    }
    this.#from = this.#letGo(was, now);
    this.#movedAt = now;
    this.#blocks = next;
    this.#wake();
  }

  /** Starts the light's passes: a count is out, and its answer comes with `show`. */
  scan(): void {
    if (this.#reduced) {
      return;
    }
    const now = performance.now();
    this.#scan = { startedAt: now, ahead: this.#standing(now) };
    this.#wake();
  }

  /** Ends the light's passes with nothing new: the count failed. */
  scanFailed(): void {
    const scan = this.#scan;
    if (scan === undefined || scan.endedAt !== undefined) {
      return;
    }
    const now = performance.now();
    scan.endedFrom = this.#across(now) ?? 0;
    scan.endedAt = now;
    scan.ahead = this.#blocks;
    this.#wake();
  }

  /** Lets `share` (0 to 1) of part `id`'s columns go, from its end: what clearing frees. */
  dissolve(id: StorageCategoryId, share: number): void {
    const block = this.#blocks.find((each) => each.id === id);
    if (this.#reduced || block === undefined || share <= 0) {
      return;
    }
    const width = Math.round(block.end - block.start);
    this.#dissolve = {
      startedAt: performance.now(),
      id,
      columns: Math.min(width, Math.max(1, Math.round(width * share))),
      gone: new Set(),
    };
    this.#wake();
  }

  /** Brings back what was letting go: clearing failed. */
  restore(): void {
    this.#dissolve = undefined;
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
    if (this.#pitchX === 0) {
      return undefined;
    }
    return blockAt(this.#blocks, x / this.#pitchX)?.id;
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
      : matrixBlocks(this.#data.parts, this.#data.capacity, this.#columns);
  }

  /** Where the parts stand at `now`, on their way if they are moving. */
  #standing(now: number): MatrixBlock[] {
    const from = this.#from;
    if (from === undefined) {
      return this.#blocks;
    }
    const progress = clamp01((now - this.#movedAt) / settleMs);
    if (progress >= 1) {
      this.#from = undefined;
      return this.#blocks;
    }
    return blocksBetween(from, this.#blocks, easeOut(progress));
  }

  /**
   * `was`, with the columns a clear let go of already gone from the end of
   * their part, so the parts after it close up from where it stops now;
   * what was still to go drifts off at once.
   */
  #letGo(was: MatrixBlock[], now: number): MatrixBlock[] {
    const dissolve = this.#dissolve;
    this.#dissolve = undefined;
    if (dissolve === undefined) {
      return was;
    }
    const block = was.find(({ id }) => id === dissolve.id);
    if (block !== undefined) {
      for (
        let column = Math.round(block.end) - dissolve.columns;
        column < Math.round(block.end);
        column += 1
      ) {
        for (let row = 0; row < matrixRows; row += 1) {
          if (!dissolve.gone.has(column * matrixRows + row)) {
            this.#release(dissolve.id, column, row, now);
          }
        }
      }
    }
    return was.map((each) =>
      each.id === dissolve.id
        ? { ...each, end: Math.max(each.start, each.end - dissolve.columns) }
        : each
    );
  }

  /** How far across the scan's light is (0 to 1, and past 1 as its trail leaves), if it shows. */
  #across(now: number): number | undefined {
    const scan = this.#scan;
    if (scan === undefined) {
      return undefined;
    }
    if (scan.endedAt === undefined || scan.endedFrom === undefined) {
      return ((now - scan.startedAt) / workMs) % 1;
    }
    const across = scan.endedFrom + (now - scan.endedAt) / revealMs;
    if (across * this.#columns > this.#columns + trail) {
      this.#scan = undefined;
      return undefined;
    }
    return across;
  }

  /** A dot of part `id` at `column`, `row` lets go: a mote drifting up. */
  #release(id: StorageCategoryId, column: number, row: number, now: number) {
    const ink = this.#inks.parts.get(id);
    if (ink === undefined) {
      return;
    }
    const size = Math.min(this.#pitchX, this.#pitchY) * partDot;
    this.#motes.push({
      x: (column + 0.5) * this.#pitchX,
      y: this.#top + (row + 0.5) * this.#pitchY,
      driftX: (hashOf(column, row, 11) - 0.5) * 22,
      driftY: -(26 + hashOf(column, row, 23) * 40),
      bornAt: now,
      size,
      alpha: Math.max(0.5, strengthOf(column, row)),
      ink,
    });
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
    const blocks = this.#standing(now);
    const across = this.#across(now);
    const scan = this.#scan;
    const front = across === undefined ? undefined : across * this.#columns;
    // What is ahead of the light dims on its first pass alone: a pass
    // after it, while a count is still out, sweeps over the parts as they
    // stand, and the answer's pass then shows the new ones behind it.
    const dim =
      scan !== undefined && (scan.endedAt ?? now) - scan.startedAt < workMs
        ? aheadDim
        : 1;
    context.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
    context.clearRect(0, 0, this.#width, this.#height);
    if (front === undefined || scan === undefined) {
      this.#paintWashes(context, blocks, 0, this.#width, 1);
    } else {
      const frontX = front * this.#pitchX;
      this.#paintWashes(context, blocks, 0, frontX, 1);
      if (scan.ahead !== undefined) {
        this.#paintWashes(context, scan.ahead, frontX, this.#width, dim);
      }
    }
    this.#paintDots(context, now, blocks, front, scan?.ahead, dim);
    if (front !== undefined) {
      this.#paintLight(context, front);
    }
    this.#paintMotes(context, now);
    const dissolving =
      this.#dissolve !== undefined &&
      now - this.#dissolve.startedAt < dissolveSpreadMs + dissolveJitterMs;
    if (
      easing ||
      this.#scan !== undefined ||
      this.#from !== undefined ||
      this.#motes.length > 0 ||
      dissolving
    ) {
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

  /** Each part's wash and edges, between `fromX` and `toX`, at `strength`. */
  #paintWashes(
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
    context.save();
    context.beginPath();
    context.rect(fromX, 0, toX - fromX, this.#height);
    context.clip();
    let usedEnd = 0;
    let lastInk: Rgb | undefined;
    for (const block of blocks) {
      const ink = this.#inks.parts.get(block.id);
      if (ink === undefined || block.end - block.start < 0.01) {
        continue;
      }
      const shown = this.#shown(block.id) * strength;
      const x0 = block.start * this.#pitchX;
      const x1 = block.end * this.#pitchX;
      context.fillStyle = css(ink, (dark ? 0.13 : 0.08) * shown);
      context.fillRect(x0, 0, x1 - x0, this.#height);
      context.fillStyle = css(ink, (dark ? 0.62 : 0.5) * shown);
      context.fillRect(x0, 0, x1 - x0, 1);
      context.fillRect(x0, this.#height - 1, x1 - x0, 1);
      if (block.start > 0.01) {
        context.fillStyle = css(ink, (dark ? 0.5 : 0.42) * shown);
        context.fillRect(x0, 0, 1, this.#height);
      }
      usedEnd = x1;
      lastInk = ink;
    }
    if (lastInk !== undefined && usedEnd < this.#width - 0.5) {
      context.fillStyle = css(lastInk, (dark ? 0.5 : 0.42) * strength);
      context.fillRect(usedEnd - 1, 0, 1, this.#height);
    }
    context.restore();
  }

  /** Every dot: of the part that stands in its column, or of the free room. */
  #paintDots(
    context: CanvasRenderingContext2D,
    now: number,
    blocks: readonly MatrixBlock[],
    front: number | undefined,
    ahead: readonly MatrixBlock[] | undefined,
    dim: number
  ): void {
    const pitch = Math.min(this.#pitchX, this.#pitchY);
    const snap = (value: number): number =>
      Math.round(value * this.#ratio) / this.#ratio;
    const square = (x: number, y: number, size: number): void => {
      context.fillRect(snap(x - size / 2), snap(y - size / 2), size, size);
    };
    for (let column = 0; column < this.#columns; column += 1) {
      const { ink, lit, shown, goesFrom } = this.#columnAt(
        column,
        blocks,
        front,
        ahead,
        dim
      );
      const x = (column + 0.5) * this.#pitchX;
      for (let row = 0; row < matrixRows; row += 1) {
        const y = this.#top + (row + 0.5) * this.#pitchY;
        if (ink === undefined) {
          context.fillStyle = this.#freeInk(lit);
          square(x, y, pitch * freeDot * (1 + lit * 0.4));
        } else if (!this.#letGoAt(column, row, goesFrom, now)) {
          context.fillStyle = css(
            lit > 0 ? toward(ink, this.#inks.scan, lit * 0.75) : ink,
            clamp01(strengthOf(column, row) * shown + lit * 0.6)
          );
          square(x, y, pitch * partDot * (1 + lit * 0.2));
        }
      }
    }
  }

  /**
   * How `column` looks: the ink of the part standing there (none in the
   * free room), how lit the scan's trail leaves it, how strongly it shows,
   * and, while its part is clearing, the column its dots let go from.
   * Ahead of the light's `front`, the parts stand where they stood before
   * (`ahead`), dimmed by `dim`.
   */
  #columnAt(
    column: number,
    blocks: readonly MatrixBlock[],
    front: number | undefined,
    ahead: readonly MatrixBlock[] | undefined,
    dim: number
  ): ColumnLook {
    const middle = column + 0.5;
    const isAhead = front !== undefined && middle > front;
    const behind =
      front === undefined ? Number.POSITIVE_INFINITY : front - middle;
    const lit = behind >= 0 && behind < trail ? (1 - behind / trail) ** 2 : 0;
    let block: MatrixBlock | undefined;
    if (!isAhead) {
      block = blockAt(blocks, middle);
    } else if (ahead !== undefined) {
      block = blockAt(ahead, middle);
    }
    if (block === undefined) {
      return { ink: undefined, lit, shown: 1, goesFrom: undefined };
    }
    const dissolve = this.#dissolve;
    const dissolving =
      dissolve === undefined || isAhead || block.id !== dissolve.id
        ? undefined
        : blocks.find(({ id }) => id === dissolve.id);
    return {
      ink: this.#inks.parts.get(block.id),
      lit,
      shown: this.#shown(block.id) * (isAhead ? dim : 1),
      goesFrom:
        dissolving === undefined || dissolve === undefined
          ? undefined
          : Math.round(dissolving.end) - dissolve.columns,
    };
  }

  /** The free room's ink, `lit` of the way to the scan's. */
  #freeInk(lit: number): string {
    const { free, scan, dark } = this.#inks;
    return css(
      lit > 0 ? toward(free, scan, lit) : free,
      (dark ? 0.2 : 0.24) + lit * 0.5
    );
  }

  /** Whether the dot at `column`, `row` of a clearing part (`goesFrom` set) has let go by `now`. */
  #letGoAt(
    column: number,
    row: number,
    goesFrom: number | undefined,
    now: number
  ): boolean {
    const dissolve = this.#dissolve;
    return (
      goesFrom !== undefined &&
      dissolve !== undefined &&
      column >= goesFrom &&
      this.#gone(dissolve, column, row, goesFrom, now)
    );
  }

  /** Whether the dot at `column`, `row` has let go by `now`; it drifts off the moment it does. */
  #gone(
    dissolve: Dissolve,
    column: number,
    row: number,
    goesFrom: number,
    now: number
  ): boolean {
    const index = column * matrixRows + row;
    if (dissolve.gone.has(index)) {
      return true;
    }
    const last = goesFrom + dissolve.columns - 1;
    const order =
      dissolve.columns <= 1 ? 0 : (last - column) / (last - goesFrom);
    const due =
      dissolve.startedAt +
      order * dissolveSpreadMs +
      hashOf(column, row, 7) * dissolveJitterMs;
    if (now < due) {
      return false;
    }
    dissolve.gone.add(index);
    this.#release(dissolve.id, column, row, now);
    return true;
  }

  /** The scan's light at `front` columns across, and the glow it leaves behind it. */
  #paintLight(context: CanvasRenderingContext2D, front: number): void {
    const { scan, dark } = this.#inks;
    const x = front * this.#pitchX;
    const glowFrom = x - trail * this.#pitchX;
    const glow = context.createLinearGradient(glowFrom, 0, x, 0);
    glow.addColorStop(0, css(scan, 0));
    glow.addColorStop(1, css(scan, dark ? 0.2 : 0.14));
    context.fillStyle = glow;
    context.fillRect(glowFrom, 0, x - glowFrom, this.#height);
    context.save();
    context.shadowColor = css(scan, 0.9);
    context.shadowBlur = 10;
    context.fillStyle = css(scan, dark ? 0.95 : 0.85);
    context.fillRect(x - 1, 0, 2, this.#height);
    context.restore();
  }

  /** Each mote where its drift has taken it, fading; those faded out are forgotten. */
  #paintMotes(context: CanvasRenderingContext2D, now: number): void {
    this.#motes = this.#motes.filter(({ bornAt }) => now - bornAt < driftMs);
    for (const mote of this.#motes) {
      const age = (now - mote.bornAt) / driftMs;
      const seconds = (now - mote.bornAt) / 1000;
      const size = mote.size * (1 - 0.5 * age);
      context.fillStyle = css(mote.ink, mote.alpha * (1 - age) ** 1.5);
      context.fillRect(
        mote.x + mote.driftX * seconds - size / 2,
        mote.y + mote.driftY * seconds - size / 2,
        size,
        size
      );
    }
  }
}
