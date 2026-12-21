import { figureSize, ringRoom, ringSide } from "./chat-chart-parts-shape.ts";
import type { TrackBar } from "./chat-chart-parts-shape.ts";
import type { ChatChartData } from "./chat-chart-schema.ts";
import type { SeriesShape } from "./chat-chart-series-shape.ts";
import { plotHeight } from "./chat-chart-shape.ts";
import type { PlotShape, PlotTick } from "./chat-chart-shape.ts";

// A chart of the chat as a picture to paste: the same drawing as on the
// page, at twice its size, in the colours and the font the page shows it
// in now (read from its elements, so it follows the theme).

let probe: CanvasRenderingContext2D | null | undefined;

const seen = new Map<string, [number, number, number, number]>();

/** Any CSS colour as red, green, blue and alpha, by letting a canvas paint it; remembered, as pictures repeat their colours. */
const rgba = (color: string): [number, number, number, number] => {
  const known = seen.get(color);
  if (known) {
    return known;
  }
  if (probe === undefined) {
    probe = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
  }
  if (!probe) {
    // The ink, near enough, where there is no canvas to paint with.
    return [6, 45, 34, 1];
  }
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000";
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 255] = probe.getImageData(0, 0, 1, 1).data;
  const found: [number, number, number, number] = [r, g, b, a / 255];
  seen.set(color, found);
  return found;
};

const scale = 2;
const padding = 24;
/** The rows of words, each its line's height and the size of its letters. */
const rows = {
  title: { line: 20, size: 14 },
  headline: { line: 32, size: 24 },
  tick: { line: 20, size: 13 },
  part: { line: 20, size: 14 },
  caption: { line: 20, size: 14 },
} as const;
const gap = 16;

/** Which elements of the figure the picture reads its colours from. */
export const pictureParts = {
  title: "chat-chart-title",
  plot: "chat-chart-plot",
  base: "chat-chart-base",
  /** One per part or series, in its colour. */
  key: "chat-chart-key",
  track: "chat-chart-track",
} as const;

/** The colours as the page shows them. */
const paletteOf = (figure: HTMLElement) => {
  const styleOf = (part: string) =>
    getComputedStyle(figure.querySelector(`[data-slot="${part}"]`) ?? figure);
  const own = getComputedStyle(figure);
  return {
    ground: own.backgroundColor,
    ink: own.color,
    muted: styleOf(pictureParts.title).color,
    accent: styleOf(pictureParts.plot).color,
    grid: styleOf(pictureParts.base).stroke,
    track: styleOf(pictureParts.track).backgroundColor,
    keys: Array.from(
      figure.querySelectorAll(`[data-slot="${pictureParts.key}"]`),
      (key) => getComputedStyle(key).color
    ),
    family: own.fontFamily,
  };
};

type Palette = ReturnType<typeof paletteOf>;

/** A chart's drawing in a picture: how tall it is, and how it is drawn from where the context stands. */
export type PictureBody = (
  context: CanvasRenderingContext2D,
  palette: Palette,
  width: number
) => { height: number; draw: () => void };

/** `text`, cut with an ellipsis where it is wider than `room`. */
const fitted = (
  context: CanvasRenderingContext2D,
  text: string,
  room: number
): string => {
  if (context.measureText(text).width <= room) {
    return text;
  }
  const letters = Array.from(
    new Intl.Segmenter().segment(text),
    ({ segment }) => segment
  );
  const cut = (count: number) =>
    `${letters.slice(0, count).join("").trimEnd()}…`;
  // Halved, not letter by letter: a label may be of any length.
  let fits = 0;
  let over = letters.length;
  while (over - fits > 1) {
    const middle = Math.floor((fits + over) / 2);
    if (context.measureText(cut(middle)).width <= room) {
      fits = middle;
    } else {
      over = middle;
    }
  }
  return fits === 0 ? "" : cut(fits);
};

/** `text` in lines no wider than `room`, broken between words. */
const wrapped = (
  context: CanvasRenderingContext2D,
  text: string,
  room: number
): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/u)) {
    const longer = line === "" ? word : `${line} ${word}`;
    if (line !== "" && context.measureText(longer).width > room) {
      lines.push(line);
      line = word;
    } else {
      line = longer;
    }
  }
  return [...lines, line];
};

/** Fills an SVG path. */
const fillPath = (context: CanvasRenderingContext2D, path: string): void => {
  // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- a canvas, not an array
  context.fill(new Path2D(path));
};

const fontOf = (palette: Palette, size: number, weight = 400): string =>
  `${weight} ${size}px ${palette.family}`;

/** Draws a line in the context's stroke, and the hollow dot that ends it. */
const drawLine = (
  context: CanvasRenderingContext2D,
  path: string,
  end: { x: number; y: number } | undefined,
  ground: string
): void => {
  context.lineWidth = 2;
  context.lineJoin = "round";
  context.lineCap = "round";
  context.stroke(new Path2D(path));
  if (end !== undefined) {
    context.beginPath();
    context.arc(end.x, end.y, 3.5, 0, Math.PI * 2);
    context.fillStyle = ground;
    context.fill();
    context.stroke();
  }
};

/** Draws the plot of one series, its top left corner where the context stands. */
const drawPlot = (
  context: CanvasRenderingContext2D,
  shape: PlotShape,
  palette: Palette
): void => {
  context.lineWidth = 1;
  context.strokeStyle = palette.grid;
  context.beginPath();
  for (const x of shape.grid) {
    context.moveTo(x, 0);
    context.lineTo(x, plotHeight);
  }
  const base = Math.round(shape.base) - 0.5;
  context.moveTo(0, base);
  context.lineTo(shape.width, base);
  context.stroke();

  context.fillStyle = palette.accent;
  for (const [index, bar] of shape.bars.entries()) {
    context.globalAlpha = index === shape.peak ? 1 : 0.72;
    fillPath(context, bar);
  }
  context.globalAlpha = 1;

  const last = shape.points.at(-1);
  if (shape.line !== "" && last !== undefined) {
    const [red, green, blue] = rgba(palette.accent);
    const wash = context.createLinearGradient(0, 0, 0, plotHeight);
    wash.addColorStop(0, `rgba(${red}, ${green}, ${blue}, 0.22)`);
    wash.addColorStop(1, `rgba(${red}, ${green}, ${blue}, 0.02)`);
    context.fillStyle = wash;
    fillPath(context, shape.area);
    context.strokeStyle = palette.accent;
    drawLine(context, shape.line, last, palette.ground);
  }

  context.font = fontOf(palette, 12, 500);
  context.lineWidth = 3;
  context.lineJoin = "round";
  for (const { anchor, text, x, y } of shape.labels) {
    context.textAlign = anchor === "middle" ? "center" : anchor;
    context.strokeStyle = palette.ground;
    context.strokeText(text, x, y);
    context.fillStyle = palette.ink;
    context.fillText(text, x, y);
  }
};

/** How much room the points' names take under a plot. */
const ticksHeight = 8 + rows.tick.line;

/** Draws the points' names under a plot `width` wide, from where the context stands. */
const drawTicks = (
  context: CanvasRenderingContext2D,
  palette: Palette,
  {
    labels,
    ticks,
    width,
  }: {
    labels: readonly string[];
    ticks: readonly PlotTick[];
    width: number;
  }
): void => {
  const places = { start: 0, end: width };
  context.font = fontOf(palette, rows.tick.size);
  context.fillStyle = palette.muted;
  for (const { at, index, room, x } of ticks) {
    context.textAlign = at === "middle" ? "center" : at;
    context.fillText(
      fitted(context, labels[index] ?? "", room),
      at === "middle" ? x : places[at],
      plotHeight + 8 + 14
    );
  }
  context.textAlign = "start";
};

/** One series of points, with their names under it. */
export const pointsBody =
  (shape: PlotShape, labels: readonly string[]): PictureBody =>
  (context, palette) => ({
    height: plotHeight + ticksHeight,
    draw: () => {
      drawPlot(context, shape, palette);
      drawTicks(context, palette, {
        labels,
        ticks: shape.ticks,
        width: shape.width,
      });
    },
  });

/** How wide a key's dot is, and the room after it. */
const dotSize = 8;
const dotRoom = dotSize + 8;

const drawDot = (
  context: CanvasRenderingContext2D,
  colour: string | undefined,
  x: number,
  y: number
): void => {
  context.fillStyle = colour ?? "transparent";
  context.beginPath();
  context.arc(x + dotSize / 2, y, dotSize / 2, 0, Math.PI * 2);
  context.fill();
};

/** The series `shown`, named over their plot. */
export const seriesBody =
  (
    shape: SeriesShape,
    labels: readonly string[],
    shown: readonly { name: string; series: number }[]
  ): PictureBody =>
  (context, palette, width) => {
    const lineHeight = rows.part.line + 8;
    context.font = fontOf(palette, rows.part.size);
    let x = 0;
    let line = 0;
    const names = shown.map(({ name, series }) => {
      const text = fitted(context, name, width - dotRoom);
      const room = dotRoom + context.measureText(text).width;
      if (x > 0 && x + room > width) {
        x = 0;
        line += 1;
      }
      const at = { series, text, x, y: line * lineHeight };
      x += room + 16;
      return at;
    });
    const legend = line * lineHeight + rows.part.line + gap;
    return {
      height: legend + plotHeight + ticksHeight,
      draw: () => {
        context.font = fontOf(palette, rows.part.size);
        for (const name of names) {
          drawDot(context, palette.keys[name.series], name.x, name.y + 10);
          context.fillStyle = palette.ink;
          context.fillText(name.text, name.x + dotRoom, name.y + 15);
        }
        context.translate(0, legend);
        context.font = fontOf(palette, 12);
        context.lineWidth = 1;
        context.strokeStyle = palette.grid;
        context.fillStyle = palette.muted;
        context.textAlign = "end";
        for (const { text, y } of shape.grid) {
          context.fillText(text, shape.left - 10, y + 4);
          context.beginPath();
          context.moveTo(shape.left, y);
          context.lineTo(width, y);
          context.stroke();
        }
        context.translate(shape.left, 0);
        for (const { path, series } of shape.bars) {
          context.fillStyle = palette.keys[series] ?? palette.accent;
          fillPath(context, path);
        }
        if (shape.bars.length > 0 && shape.base !== undefined) {
          context.globalAlpha = 0.6;
          context.strokeStyle = palette.muted;
          context.beginPath();
          context.moveTo(0, shape.base);
          context.lineTo(shape.width, shape.base);
          context.stroke();
          context.globalAlpha = 1;
        }
        for (const { path, points, series } of shape.lines) {
          context.strokeStyle = palette.keys[series] ?? palette.accent;
          drawLine(context, path, points.at(-1), palette.ground);
        }
        drawTicks(context, palette, {
          labels,
          ticks: shape.ticks,
          width: shape.width,
        });
      },
    };
  };

/** A part of a whole, or a thing ranked, as it is written: its share only where it has one. */
export interface PartRow {
  label: string;
  value: string;
  share: string | undefined;
}

/** Draws `rowsShown` in columns from `x` to `right`: the name, the value, and the share. */
const drawRows = (
  context: CanvasRenderingContext2D,
  palette: Palette,
  rowsShown: readonly PartRow[],
  { pitch, right, x }: { pitch: number; right: number; x: number }
): void => {
  const widest = (texts: readonly (string | undefined)[]): number =>
    Math.max(
      0,
      ...texts.map((text) =>
        text === undefined ? 0 : context.measureText(text).width
      )
    );
  const plain = fontOf(palette, rows.part.size);
  const strong = fontOf(palette, rows.part.size, 500);
  context.font = plain;
  const shares = widest(rowsShown.map(({ share }) => share));
  const values = right - (shares === 0 ? 0 : shares + 12);
  context.font = strong;
  const room = values - widest(rowsShown.map(({ value }) => value)) - 12 - x;
  for (const [index, { label, share, value }] of rowsShown.entries()) {
    const y = index * pitch + 15;
    context.font = plain;
    context.textAlign = "start";
    context.fillStyle = palette.ink;
    context.fillText(fitted(context, label, room), x, y);
    context.textAlign = "end";
    if (share !== undefined) {
      context.fillStyle = palette.muted;
      context.fillText(share, right, y);
    }
    context.font = strong;
    context.fillStyle = palette.ink;
    context.fillText(value, values, y);
  }
  context.textAlign = "start";
};

/** A ring of parts, each named beside it, or under it when `narrow`. */
export const ringBody =
  ({
    middle,
    narrow,
    paths,
    rows: parts,
  }: {
    middle: { figure: string; under: string };
    narrow: boolean;
    paths: readonly string[];
    rows: readonly PartRow[];
  }): PictureBody =>
  (context, palette, width) => {
    const pitch = rows.part.line + 8;
    const list = parts.length * pitch - 8;
    const height = narrow ? ringSide + 20 + list : Math.max(ringSide, list);
    return {
      height,
      draw: () => {
        context.save();
        context.translate(
          narrow ? (width - ringSide) / 2 : 0,
          narrow ? 0 : (height - ringSide) / 2
        );
        for (const [index, path] of paths.entries()) {
          context.fillStyle = palette.keys[index] ?? palette.accent;
          fillPath(context, path);
        }
        const size = figureSize(middle.figure);
        context.textAlign = "center";
        context.fillStyle = palette.ink;
        context.font = fontOf(palette, size, 600);
        context.fillText(middle.figure, ringSide / 2, ringSide / 2 + 3);
        context.fillStyle = palette.muted;
        context.font = fontOf(palette, rows.tick.size);
        context.fillText(
          fitted(context, middle.under, ringRoom),
          ringSide / 2,
          ringSide / 2 + 21
        );
        context.restore();

        const x = narrow ? 0 : ringSide + 32;
        context.translate(0, narrow ? ringSide + 20 : (height - list) / 2);
        for (const index of parts.keys()) {
          drawDot(context, palette.keys[index], x, index * pitch + 10);
        }
        drawRows(context, palette, parts, {
          pitch,
          right: width,
          x: x + dotRoom + 4,
        });
      },
    };
  };

/** Things ranked, the largest first, each over its bar. */
export const rankingBody =
  (things: readonly PartRow[], bars: readonly TrackBar[]): PictureBody =>
  (context, palette, width) => {
    const thick = 3;
    const own = rows.part.line + 8 + thick;
    const rowGap = 20;
    const pitch = own + rowGap;
    return {
      height: things.length * pitch - rowGap,
      draw: () => {
        const bar = (colour: string, x: number, y: number, length: number) => {
          context.fillStyle = colour;
          context.beginPath();
          context.roundRect(x, y, length, thick, thick / 2);
          context.fill();
        };
        context.font = fontOf(palette, rows.part.size);
        const rank = context.measureText(`#${things.length}`).width;
        for (const [index, { from, length }] of bars.entries()) {
          const y = index * pitch;
          context.fillStyle = palette.muted;
          context.fillText(`#${index + 1}`, 0, y + 15);
          bar(palette.track, 0, y + own - thick, width);
          bar(
            palette.keys[0] ?? palette.accent,
            from * width,
            y + own - thick,
            length * width
          );
        }
        drawRows(context, palette, things, {
          pitch,
          right: width,
          x: rank + 12,
        });
      },
    };
  };

/**
 * The chart `figure` shows, its drawing `width` wide, as a PNG. Refused
 * when the browser can't draw it.
 */
export const chartPicture = async (
  figure: HTMLElement,
  { caption: sentence, headline, title }: ChatChartData,
  width: number,
  body: PictureBody
): Promise<Blob> => {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("The chart can't be drawn as a picture here");
  }
  const palette = paletteOf(figure);
  context.font = fontOf(palette, rows.caption.size);
  const caption =
    sentence === undefined ? [] : wrapped(context, sentence, width);
  const { draw, height: drawing } = body(context, palette, width);
  const head =
    rows.title.line + (headline === undefined ? 0 : rows.headline.line);
  const foot =
    caption.length === 0 ? 0 : 12 + caption.length * rows.caption.line;
  const wide = width + 2 * padding;
  const tall = 2 * padding + head + gap + drawing + foot;
  // Sizing it clears what was set on it, so it comes before all drawing.
  canvas.width = Math.round(wide * scale);
  canvas.height = Math.round(tall * scale);
  context.scale(scale, scale);
  context.fillStyle = palette.ground;
  context.fillRect(0, 0, wide, tall);
  context.translate(padding, padding);
  context.textBaseline = "alphabetic";

  context.font = fontOf(palette, rows.title.size);
  context.fillStyle = palette.muted;
  context.fillText(fitted(context, title, width), 0, 15);
  if (headline !== undefined) {
    context.font = fontOf(palette, rows.headline.size, 600);
    context.fillStyle = palette.ink;
    context.fillText(fitted(context, headline, width), 0, rows.title.line + 25);
  }

  context.save();
  context.translate(0, head + gap);
  draw();
  context.restore();

  context.translate(0, head + gap + drawing);
  context.font = fontOf(palette, rows.caption.size);
  context.fillStyle = palette.ink;
  for (const [index, line] of caption.entries()) {
    context.fillText(line, 0, 12 + index * rows.caption.line + 15);
  }

  // oxlint-disable-next-line promise/avoid-new -- a canvas gives its blob by a callback
  const picture = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/png");
  });
  if (picture === null) {
    throw new Error("The chart couldn't be made a PNG");
  }
  return picture;
};
