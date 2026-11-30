import { providerFetch } from "@grasp-os/runtime/connector";

import { graphBase, graphErrors, graphHost, positionOf } from "./graph.ts";

// Microsoft Graph, as the syncs reach it: plain `fetch` through connect's
// egress, Graph's error answers read as the connector's `graphErrors`
// says. Only the syncs import this, until they move to the SDK too
// (GRA-2311).

/** A Graph URL: the path as given, with the query's set values. */
export const graphUrl = (
  path: string,
  query: Readonly<Record<string, string | undefined>> = {}
): URL => {
  const url = new URL(`https://${graphHost}${graphBase}${path}`);
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) {
      url.searchParams.set(name, value);
    }
  }
  return url;
};

/** `url` at the position `page` names (from `nextOf`), if any. */
export const atPage = (url: URL, page: string | undefined): URL => {
  for (const [name, value] of Object.entries(positionOf(page))) {
    url.searchParams.set(name, value);
  }
  return url;
};

const graph = providerFetch({
  name: "Microsoft 365",
  errorCodeOf: graphErrors.code,
  invalidStatuses: graphErrors.invalid,
});

/** The ToolError Graph's answer to a GET that isn't a success stands for. */
export const graphFailure = graph.failure;
