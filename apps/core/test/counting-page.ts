/**
 * A page counting its own clicks, held in its state, with a chart of them
 * below when `chart`: a write that adds the chart is the page's first
 * import of the kit's chart file (preview-hot-updates.test.ts,
 * e2e/chat-preview.e2e.ts).
 */
export const countingPage = (
  chart: boolean
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@grasp-os/app-kit/components/button";
${
  chart
    ? `import { ChartContainer } from "@grasp-os/app-kit/components/chart";
import { Bar, BarChart } from "recharts";
`
    : ""
}
const Desk = () => {
  const [count, setCount] = useState(0);
  return (
    <main className="flex flex-col gap-4 p-6">
      <Button onClick={() => setCount((counted) => counted + 1)}>Add one</Button>
      <output>{count} clicked</output>${
        chart
          ? `
      <ChartContainer config={{ clicks: { color: "var(--chart-1)", label: "Clicks" } }} className="min-h-50 w-full">
        <BarChart data={[{ clicks: count, day: "Today" }]}>
          <Bar dataKey="clicks" fill="var(--color-clicks)" />
        </BarChart>
      </ChartContainer>`
          : ""
      }
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Desk });
`;
