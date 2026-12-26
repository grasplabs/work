import { createFileRoute } from "@tanstack/react-router";

import { AppsAsked } from "../admin/integrations.tsx";
import type { OpenOnPage } from "../admin/integrations.tsx";
import { loadConnectorAsks } from "../admin/org-loads.ts";
import { freshMs } from "../admin/org-reads.ts";

const Integrations = () => {
  const { asks } = Route.useLoaderData();
  return <AppsAsked asks={asks} open={Route.useSearch()} />;
};

/** A search's value, when it is text. */
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * The apps the companies asked Grasp to add, and the servers they
 * suggested to its catalog (src/admin/integrations.tsx).
 */
export const Route = createFileRoute("/connectors")({
  // One sheet at a time: the app's, when an address names both.
  validateSearch: (search: Record<string, unknown>): OpenOnPage => {
    const app = textOf(search.app);
    if (app !== undefined) {
      return { app };
    }
    const server = textOf(search.server);
    return server === undefined ? {} : { server };
  },
  loader: loadConnectorAsks,
  staleTime: freshMs,
  // A preload reads nothing: opened, the page loads anew and reads them.
  preloadStaleTime: 0,
  component: Integrations,
});
