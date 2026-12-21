import { createFileRoute } from "@tanstack/react-router";

import { AppsAsked } from "../admin/integrations.tsx";
import type { OpenOnPage } from "../admin/integrations.tsx";
import { loadEveryAdmin } from "../admin/org-loads.ts";
import { freshMs } from "../admin/org-reads.ts";

const Integrations = () => {
  const { admins } = Route.useLoaderData();
  return <AppsAsked admins={admins} open={Route.useSearch()} />;
};

/** A search's value for `key`, when it is text. */
const textOf = (search: Record<string, unknown>, key: string) => {
  const value = search[key];
  return typeof value === "string" && value !== "" ? { [key]: value } : {};
};

/**
 * The apps the companies asked Grasp to add, and the servers they
 * suggested to its catalog (src/admin/integrations.tsx).
 */
export const Route = createFileRoute("/connectors")({
  validateSearch: (search: Record<string, unknown>): OpenOnPage => ({
    ...textOf(search, "app"),
    ...textOf(search, "server"),
  }),
  loader: loadEveryAdmin,
  staleTime: freshMs,
  // A preload reads nothing: opened, the page loads anew and reads them.
  preloadStaleTime: 0,
  component: Integrations,
});
