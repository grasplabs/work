/**
 * How the admin calls an organization's core: through the router, over
 * its service binding, as everyone's request reaches a core
 * (`@grasp-os/shared/deployer/core-address`).
 */
import "@tanstack/react-start/server-only";
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import { requestIdHeader } from "@grasp-os/shared/http";

/** Client `hostname`'s core as the router reaches it, over its service binding `router`. */
export const routedCore = (router: Fetcher, hostname: string): CoreAddress => ({
  origin: `https://${hostname}`,
  fetch: async (input, init) => await router.fetch(input, init),
});

/**
 * Whether core gave `response` (it tags every answer with its request ID):
 * not the router's own answer, such as its 404 for a hostname its map
 * doesn't route.
 */
export const answeredByCore = (response: Response): boolean =>
  response.headers.has(requestIdHeader);
