import { z } from "zod";

// What a `chart` code block in an answer holds, and the words around it,
// as the agent is told to write it (core's `charts` section,
// apps/core/src/chat/assistant/agent.ts): one series of points, the parts of a
// whole, or two to four series side by side.

/** A line of words, trimmed; none when it is empty or null, as a model may write one it left out. */
const words = z
  .string()
  .trim()
  .nullish()
  .transform((text) => (text === "" || text === null ? undefined : text));

const name = z.string().trim().min(1);

/** The words every chart may have. */
const around = {
  /** What it counts, and when ("Daily orders · October"). */
  title: name,
  /** The one figure that matters ("4,582 orders"). */
  headline: words,
  /** What a value is in ("orders", "€", "%"). */
  unit: words,
  /** What it shows, in one sentence. */
  caption: words,
};

/** Past this a sum of values is no longer exact, so none that is added up may be larger. */
const addable = z.number().min(-1e15).max(1e15);

/** How many parts a ring shows apart: as many as it has colours. */
const ringParts = 6;

const pointsSchema = z.object({
  ...around,
  /** How it is drawn at first; a line alone is an area here. */
  type: z
    .enum(["area", "line", "bar"])
    .default("area")
    .transform((type): "area" | "bar" => (type === "bar" ? "bar" : "area")),
  data: z
    .array(z.object({ label: name, value: z.number() }))
    .min(2)
    .max(120),
});

const partsSchema = z
  .object({
    ...around,
    type: z.enum(["donut", "pie", "horizontal-bar"]),
    data: z
      .array(z.object({ label: name, value: addable }))
      .min(2)
      .max(120),
  })
  .transform(({ type, ...chart }) => {
    // A ring can't show a part below zero, nothing at all, or more parts
    // than it has colours: those are ranked as bars, so nothing is lost.
    const round =
      type !== "horizontal-bar" &&
      chart.data.length <= ringParts &&
      chart.data.every(({ value }) => value >= 0) &&
      chart.data.some(({ value }) => value > 0);
    return {
      ...chart,
      type: round ? ("donut" as const) : ("horizontal-bar" as const),
    };
  });

const seriesSchema = z
  .object({
    ...around,
    /** `area` and `bar` mean what they mean for one series. */
    type: z
      .enum(["line", "area", "bar", "grouped-bar", "stacked-bar"])
      .default("line")
      .transform((type): "line" | "grouped-bar" | "stacked-bar" => {
        if (type === "stacked-bar") {
          return type;
        }
        return type === "line" || type === "area" ? "line" : "grouped-bar";
      }),
    /** What each value of a point is of, in the values' order ("Revenue", "Expenses"). */
    series: z.array(name).min(2).max(4),
    data: z
      .array(z.object({ label: name, values: z.array(addable) }))
      .min(2)
      .max(120),
  })
  .refine(
    ({ data, series }) =>
      new Set(series).size === series.length &&
      data.every(({ values }) => values.length === series.length)
  );

const chatChartSchema = z.union([pointsSchema, partsSchema, seriesSchema]);

/** One series of points. */
export type PointsChart = z.output<typeof pointsSchema>;

/** The parts of a whole, or things to rank. */
export type PartsChart = z.output<typeof partsSchema>;

/** Two to four series over the same points. */
export type SeriesChart = z.output<typeof seriesSchema>;

export type ChatChartData = z.output<typeof chatChartSchema>;

/** How a chart is drawn. */
export type ChatChartType = ChatChartData["type"];

/** The chart a code block holds; none when it isn't one, and the block is then shown as its code. */
export const parseChatChart = (raw: string): ChatChartData | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return chatChartSchema.safeParse(json).data;
};
