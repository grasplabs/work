import type { MarkdownCodeBlock } from "@grasp-os/ui/components/markdown";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

import { ChartRoom } from "./chat-chart-frame.tsx";
import { PartsChartView } from "./chat-chart-parts.tsx";
import { PointsChartView } from "./chat-chart-points.tsx";
import { parseChatChart } from "./chat-chart-schema.ts";
import type { ChatChartData } from "./chat-chart-schema.ts";
import { SeriesChartView } from "./chat-chart-series.tsx";

// A `chart` code block of an answer, drawn in its place: one series of
// points (chat-chart-points.tsx), the parts of a whole or a ranking
// (chat-chart-parts.tsx), or several series side by side
// (chat-chart-series.tsx), all in one frame (chat-chart-frame.tsx). A block
// that holds no chart stays the code it is.

/** A chart in an answer; `arriving` while the answer is being written, where it fades in. */
export const ChatChart = ({
  chart,
  arriving = false,
}: {
  chart: ChatChartData;
  arriving?: boolean;
}) => {
  switch (chart.type) {
    case "area":
    case "bar": {
      return <PointsChartView arriving={arriving} chart={chart} />;
    }
    case "donut":
    case "horizontal-bar": {
      return <PartsChartView arriving={arriving} chart={chart} />;
    }
    case "line":
    case "grouped-bar":
    case "stacked-bar": {
      return <SeriesChartView arriving={arriving} chart={chart} />;
    }
    default: {
      return chart satisfies never;
    }
  }
};

/** A chart still being written: its room, and that it is being drawn, never its JSON. */
const ChartWaiting = () => {
  const { t } = useLingui();
  return (
    <ChartRoom>
      <Shimmer>{t`Drawing chart…`}</Shimmer>
    </ChartRoom>
  );
};

/**
 * A `chart` block of the agent's words as its chart; any other block, one
 * that holds no chart, and one an answer stopped in the middle of, are
 * left to Markdown, which shows their code.
 */
export const answerChart = ({
  closed,
  code,
  lang,
  streaming,
}: MarkdownCodeBlock): ReactNode => {
  if (lang !== "chart") {
    return undefined;
  }
  if (!closed) {
    return streaming ? <ChartWaiting /> : undefined;
  }
  const chart = parseChatChart(code);
  return chart === undefined ? undefined : (
    <ChatChart arriving={streaming} chart={chart} />
  );
};
