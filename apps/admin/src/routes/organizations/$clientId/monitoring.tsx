import { monitoringPeriods } from "@grasp-os/shared/deployer/monitoring";
import type {
  MonitoringPeriod,
  MonitoringRead,
} from "@grasp-os/shared/deployer/monitoring";
import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";

import { fetchMonitoring } from "../../../admin/deployer-reads.ts";
import { LoadingLines, UnreadPart } from "../../../admin/failure.tsx";
import {
  Monitoring,
  MonitoringTop,
  PeriodChoice,
} from "../../../admin/monitoring.tsx";
import { useSettled } from "../../../admin/settled.tsx";
import type { Deferred } from "../../../admin/settled.tsx";

/** What the page read: its figures, or that reading them failed. */
type Read = { read: MonitoringRead | null } | { failed: true };

const Settled = ({ read }: { read: Deferred<Read> }) => {
  const settled = useSettled(read);
  return "failed" in settled ? (
    <UnreadPart />
  ) : (
    <Monitoring read={settled.read} />
  );
};

const MonitoringPage = () => {
  const { read } = Route.useLoaderData();
  const { period = "week" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <>
      <MonitoringTop>
        <PeriodChoice
          onChange={(next) => {
            void navigate({
              search: next === "week" ? {} : { period: next },
            });
          }}
          period={period}
        />
      </MonitoringTop>
      {/* Its own key, so a new period shows its skeleton, not the last one's figures. */}
      <Suspense fallback={<LoadingLines lines={10} />} key={period}>
        {read === undefined ? (
          <LoadingLines lines={10} />
        ) : (
          <Settled read={read} />
        )}
      </Suspense>
    </>
  );
};

/**
 * An organization's Monitoring (src/admin/monitoring.tsx): how its own
 * Grasp runs on Cloudflare over the period its search names, the last 7
 * days unless it names another. Read from Cloudflare through the
 * deployer, never from its core, so it shows whether or not its core
 * answers. Not awaited, and not asked on a preload: the page shows at
 * once and fills in; a new period reads again.
 */
export const Route = createFileRoute("/organizations/$clientId/monitoring")({
  staticData: { withoutCore: true },
  validateSearch: (
    search: Record<string, unknown>
  ): { period?: MonitoringPeriod } => {
    const period = monitoringPeriods.find((each) => each === search.period);
    return period === undefined || period === "week" ? {} : { period };
  },
  loaderDeps: ({ search }) => ({ period: search.period ?? "week" }),
  loader: ({ params, deps, preload }) => ({
    // A preload asks Cloudflare nothing: the page reads once opened.
    read: preload
      ? undefined
      : (async (): Promise<Read> => {
          try {
            return {
              read: await fetchMonitoring({
                data: { clientId: params.clientId, period: deps.period },
              }),
            };
          } catch {
            return { failed: true };
          }
        })(),
  }),
  preloadStaleTime: 0,
  component: MonitoringPage,
});
