/**
 * What Grasp's own AI features (transcription, speech) cost on Grasp's
 * keys, read from what each client's core reports with its AI status
 * (src/clients/ai-status.ts, core's src/ai-status-report.ts): what each
 * call used, recorded after it, at list prices, in US dollars. For the platform: every active organization's summed, with
 * the organizations that cost the most (src/admin/platform-spend-sums.ts).
 * Read only: there is no cap on these features; staff watch what they
 * cost here instead.
 */
import "@tanstack/react-start/server-only";
import {
  defaultLiveReadLimits,
  eachLimited,
} from "@grasp-os/shared/deployer/live-reads";

import { monthSpendOf } from "../admin/platform-spend-sums.ts";
import type { PlatformSpend } from "../admin/platform-spend-sums.ts";
import { adminCaller } from "./admin-call.ts";
import { readAiStatus } from "./ai-status.ts";
import { directoryOf } from "./directory.ts";

/** The UTC month `monthsBack` before `now`'s, such as `2026-09`. */
const periodOf = (now: Date, monthsBack: number): string =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1))
    .toISOString()
    .slice(0, 7);

/**
 * Every active organization's, read from its core now, a few at a time,
 * each within its deadline: summed for the admin's own this month and last
 * (a core whose clock reads another month adds nothing to it), with each
 * organization's, the dearest this month first, then last, and its own
 * AI on Grasp's key against its limit.
 */
export const platformSpend = async (
  env: Env,
  now = new Date()
): Promise<PlatformSpend> => {
  const organizations = await directoryOf(env);
  const coreOf = await adminCaller(env, organizations);
  const active = organizations.filter(({ status }) => status === "active");
  const reports = await eachLimited(
    active,
    defaultLiveReadLimits.concurrency,
    async (client) => ({
      client,
      report: await readAiStatus(coreOf, client.id),
    })
  );
  const thisPeriod = periodOf(now, 0);
  const lastPeriod = periodOf(now, 1);
  // A core on a release before it reported spend answers its providers
  // only: not in the sums, and named for it.
  const reported = reports.flatMap(({ client, report }) =>
    report?.platformSpend === undefined
      ? []
      : [
          {
            client,
            spend: report.platformSpend,
            graspAi: report.graspAi ?? null,
          },
        ]
  );
  const months = reported.flatMap(({ spend }) => [
    spend.thisMonth,
    spend.lastMonth,
  ]);
  const byOrganization = reported
    .map(({ client, spend: reportedSpend, graspAi }) => {
      const own = [reportedSpend.thisMonth, reportedSpend.lastMonth];
      return {
        clientId: client.id,
        name: client.name,
        thisMonth: monthSpendOf(thisPeriod, own).micros,
        lastMonth: monthSpendOf(lastPeriod, own).micros,
        graspAi:
          graspAi === null
            ? null
            : { spent: graspAi.spentMicros, limit: graspAi.limitMicros },
      };
    })
    .toSorted(
      (one, other) =>
        other.thisMonth - one.thisMonth ||
        other.lastMonth - one.lastMonth ||
        one.name.localeCompare(other.name)
    );
  return {
    thisMonth: monthSpendOf(thisPeriod, months),
    lastMonth: monthSpendOf(lastPeriod, months),
    byOrganization,
    organizations: active.length,
    unread: reports
      .filter(({ report }) => report === null)
      .map(({ client }) => ({ clientId: client.id, name: client.name })),
    unreported: reports
      .filter(
        ({ report }) => report !== null && report.platformSpend === undefined
      )
      .map(({ client }) => ({ clientId: client.id, name: client.name })),
  };
};
