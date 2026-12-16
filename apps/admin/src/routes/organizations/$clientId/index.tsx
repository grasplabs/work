import { createFileRoute } from "@tanstack/react-router";

import { fetchClientSetup } from "../../../admin/deployer-reads.ts";
import { freshMs } from "../../../admin/org-reads.ts";
import { Overview } from "../../../admin/overview.tsx";
import { fetchClientAiStatus } from "../../../clients/org-functions.ts";

const OverviewPage = () => {
  const { setup, aiStatus } = Route.useLoaderData();
  const { runDays = 30 } = Route.useSearch();
  return <Overview aiStatus={aiStatus} setup={setup} runDays={runDays} />;
};

/** `read`, or null where it fails: a part says so in its place, never the route's error page. */
const orNull = async <T,>(read: () => Promise<T>): Promise<T | null> => {
  try {
    return await read();
  } catch {
    return null;
  }
};

/**
 * An organization's overview (src/admin/overview.tsx): what comes next,
 * how it is doing, what else needs Grasp, what happened lately, and a
 * way into each section. Its recent history (the admin's own records)
 * and its AI status (asked of its core) aren't awaited: each fills in its
 * own place. Never preloaded, as its organization's page isn't
 * (src/routes/organizations/$clientId.tsx): it loads once opened.
 */
export const Route = createFileRoute("/organizations/$clientId/")({
  validateSearch: (search: Record<string, unknown>): { runDays?: 7 } =>
    search.runDays === 7 ? { runDays: 7 } : {},
  loader: ({ params }) => {
    const data = { clientId: params.clientId };
    return {
      setup: orNull(async () => await fetchClientSetup({ data })),
      aiStatus: orNull(async () => await fetchClientAiStatus({ data })),
    };
  },
  // Moving between its sections reads it no more often than the page's own read.
  staleTime: freshMs,
  preload: false,
  component: OverviewPage,
});
