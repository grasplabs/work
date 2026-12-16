import {
  ChartBar,
  ChartContainer,
  ChartGrid,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from "@grasp-os/ui/components/chart";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { whole } from "./words.ts";

const styles = stylex.create({
  stack: {
    // Only the failure series uses solid bars. Preserve the completion dither.
    "--damsko-chart-plain": colors.destructive,
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
});

/** Both views use the same two windows within the 30 days reported. */
export const RunPeriod = ({
  days,
  onChange,
}: {
  days: 7 | 30;
  onChange: (days: 7 | 30) => void;
}) => (
  <ToggleGroup
    aria-label="Period"
    value={[String(days)]}
    onValueChange={([next]) => {
      if (next === "7" || next === "30") {
        onChange(next === "7" ? 7 : 30);
      }
    }}
  >
    <ToggleGroupItem value="7">7 days</ToggleGroupItem>
    <ToggleGroupItem value="30">30 days</ToggleGroupItem>
  </ToggleGroup>
);

export const countTick = (value: string | number): string =>
  Number.isInteger(Number(value)) ? whole(Number(value)) : "";

/** Failures often vanish on a shared scale. Keep days aligned and label each scale. */
export const RunCharts = ({
  data,
}: {
  data: readonly { day: string; done: number; failed: number }[];
}) => {
  const hasCompleted = data.some((row) => row.done > 0);
  const hasFailures = data.some((row) => row.failed > 0);
  return (
    <div {...stylex.props(styles.stack)}>
      {hasCompleted || !hasFailures ? (
        <>
          <Text size="sm" weight="medium">
            Completed runs per day
          </Text>
          <ChartContainer
            aria-label="Completed runs per day"
            config={{ done: { label: "Completed" } }}
            data={data.map(({ day, done }) => ({ day, done }))}
            height={hasFailures ? 188 : 208}
            summary={`${whole(data.reduce((total, row) => total + row.done, 0))} completed runs.`}
            xKey="day"
          >
            <ChartGrid />
            <ChartXAxis />
            <ChartYAxis width={64} valueFormatter={countTick} />
            <ChartBar dataKey="done" pattern="dither-pixels" />
            <ChartTooltip />
          </ChartContainer>
        </>
      ) : null}
      {hasFailures ? (
        <>
          <Text size="sm" weight="medium">
            Failed runs per day
          </Text>
          <ChartContainer
            aria-label="Failed runs per day"
            config={{ failed: { label: "Failed" } }}
            data={data.map(({ day, failed }) => ({ day, failed }))}
            height={hasCompleted ? 188 : 208}
            summary={`${whole(data.reduce((total, row) => total + row.failed, 0))} failed runs.`}
            xKey="day"
          >
            <ChartGrid />
            <ChartXAxis />
            <ChartYAxis width={64} valueFormatter={countTick} />
            <ChartBar dataKey="failed" />
            <ChartTooltip />
          </ChartContainer>
        </>
      ) : null}
    </div>
  );
};
