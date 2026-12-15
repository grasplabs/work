import { z } from "zod";

// What a `chart` code block in an answer holds: one series of points, and
// the words around it, as the agent is told to write it (core's `charts`
// section, apps/core/src/agent.ts).

/** A line of words, trimmed; none when it is empty or null, as a model may write one it left out. */
const words = z
  .string()
  .trim()
  .nullish()
  .transform((text) => (text === "" || text === null ? undefined : text));

const chatChartSchema = z.object({
  /** What it counts, and when ("Daily orders · October"). */
  title: z.string().trim().min(1),
  /** The one figure that matters ("4,582 orders"). */
  headline: words,
  /** How it is drawn at first; a line is an area here. */
  type: z
    .enum(["area", "line", "bar"])
    .default("area")
    .transform((type) => (type === "bar" ? "bar" : "area")),
  /** What a value is in ("orders", "€", "%"). */
  unit: words,
  /** What it shows, in one sentence. */
  caption: words,
  data: z
    .array(z.object({ label: z.string().trim().min(1), value: z.number() }))
    .min(2)
    .max(120),
});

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
