import { rgba } from "../brain/dot-ink.ts";
import type { ChatChartData } from "./chat-chart-schema.ts";
import { plotHeight } from "./chat-chart-shape.ts";
import type { PlotShape } from "./chat-chart-shape.ts";

// A chart of the chat as a picture to paste: the same drawing as on the
// page, at twice its size, in the colours and the font the page shows it
// in now (read from its elements, so it follows the theme).

const scale = 2;
const padding = 24;
/** The rows of words, each its line's height and the size of its letters. */
const rows = {
  title: { line: 20, size: 14 },
  headline: { line: 32, size: 24 },
  tick: { line: 20, size: 13 },
  caption: { line: 20, size: 14 },
} as const;
const gap = 16;

/** Which elements of the figure the picture reads its colours from. */
export const pictureParts = {
  title: "chat-chart-title",
  plot: "chat-chart-plot",
  base: "chat-chart-base",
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
    family: own.fontFamily,
  };
};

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

/** Draws the plot, its top left corner where the context stands. */
const drawPlot = (
  context: CanvasRenderingContext2D,
  shape: PlotShape,
  palette: ReturnType<typeof paletteOf>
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
    // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- a canvas, not an array
    context.fill(new Path2D(bar));
  }
  context.globalAlpha = 1;

  const last = shape.points.at(-1);
  if (shape.line !== "" && last !== undefined) {
    const [red, green, blue] = rgba(palette.accent);
    const wash = context.createLinearGradient(0, 0, 0, plotHeight);
    wash.addColorStop(0, `rgba(${red}, ${green}, ${blue}, 0.22)`);
    wash.addColorStop(1, `rgba(${red}, ${green}, ${blue}, 0.02)`);
    context.fillStyle = wash;
    // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- a canvas, not an array
    context.fill(new Path2D(shape.area));
    context.lineWidth = 2;
    context.lineJoin = "round";
    context.lineCap = "round";
    context.strokeStyle = palette.accent;
    context.stroke(new Path2D(shape.line));
    context.beginPath();
    context.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
    context.fillStyle = palette.ground;
    context.fill();
    context.stroke();
  }

  context.font = `500 12px ${palette.family}`;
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

/** The chart `figure` shows, drawn as `shape`, as a PNG. Refused when the browser can't draw it. */
export const chartPicture = async (
  figure: HTMLElement,
  chart: ChatChartData,
  shape: PlotShape
): Promise<Blob> => {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("The chart can't be drawn as a picture here");
  }
  const palette = paletteOf(figure);
  const fontOf = (size: number, weight = 400) =>
    `${weight} ${size}px ${palette.family}`;
  context.font = fontOf(rows.caption.size);
  const caption =
    chart.caption === undefined
      ? []
      : wrapped(context, chart.caption, shape.width);
  const head =
    rows.title.line + (chart.headline === undefined ? 0 : rows.headline.line);
  const foot =
    rows.tick.line +
    8 +
    (caption.length === 0 ? 0 : 12 + caption.length * rows.caption.line);
  const width = shape.width + 2 * padding;
  const height = 2 * padding + head + gap + plotHeight + foot;
  // Sizing it clears what was set on it, so it comes before all drawing.
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  context.fillStyle = palette.ground;
  context.fillRect(0, 0, width, height);
  context.translate(padding, padding);
  context.textBaseline = "alphabetic";

  context.font = fontOf(rows.title.size);
  context.fillStyle = palette.muted;
  context.fillText(fitted(context, chart.title, shape.width), 0, 15);
  if (chart.headline !== undefined) {
    context.font = fontOf(rows.headline.size, 600);
    context.fillStyle = palette.ink;
    context.fillText(
      fitted(context, chart.headline, shape.width),
      0,
      rows.title.line + 25
    );
  }

  context.translate(0, head + gap);
  drawPlot(context, shape, palette);

  context.translate(0, plotHeight + 8);
  context.font = fontOf(rows.tick.size);
  context.fillStyle = palette.muted;
  for (const { at, index, room, x } of shape.ticks) {
    context.textAlign = at === "middle" ? "center" : at;
    context.fillText(
      fitted(context, chart.data[index]?.label ?? "", room),
      x,
      14
    );
  }
  context.textAlign = "start";
  context.font = fontOf(rows.caption.size);
  context.fillStyle = palette.ink;
  for (const [index, line] of caption.entries()) {
    context.fillText(
      line,
      0,
      rows.tick.line + 12 + index * rows.caption.line + 15
    );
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
