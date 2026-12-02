import "@tanstack/react-start/server-only";
import { requestIdHeader } from "@grasp-os/shared/http";
import type { RouterTarget } from "@grasp-os/shared/router";

// How the admin reaches a Grasp Cloud client's core, never over the public
// internet (GRA-283), two ways:
// - Its calls to an organization (the snapshot, summary, onboarding,
//   kickoff, commands, AI status, the Brain, a staff question, the grid's
//   health): through the router, over the admin's service binding to it
//   (`routedCore`), as everyone's request reaches a core. The router finds
//   the core by the client's hostname and adds the router secret itself;
//   the request signs with the client's admin call secret where core asks
//   for it.
// - The deployer's own checks of a core (the smoke check and probe before
//   the hostname is in the router's map, drift): its script in the
//   clients' dispatch namespace, through the admin's own binding of it
//   (`DISPATCHER`, the namespace the router binds, `coreAddressOf`), with
//   the router secret it derives.
//
// A map entry naming a core's own workers.dev origin (an account of its
// own, a placement since retired) is never reached at all: it reads as
// not reachable, never as a request over the internet. On-prem cores
// aren't reached either: an install calls out to Grasp (GRA-1291), so
// what it is sent arrives by another way than a `CoreAddress`.

/** Where a client's core answers, and how to send it a request. */
export interface CoreAddress {
  /** The origin a request's URL names: the client's hostname. */
  readonly origin: string;
  /** Sends a request to that core alone: through the router, or the dispatch namespace. */
  readonly fetch: typeof fetch;
}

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

/** The dispatch namespace, as the admin uses it: one script's Worker by name. */
export interface ClientDispatcher {
  get: (script: string) => { fetch: typeof fetch };
}

/**
 * Where `target`'s core answers for `hostname`: its script through
 * `dispatcher`. Undefined for anything the namespace can't reach (no
 * dispatcher bound, or a target that isn't a script in it), which the
 * caller reads as not reachable, never as somewhere else.
 */
export const coreAddressOf = (
  target: RouterTarget,
  hostname: string,
  dispatcher: ClientDispatcher | undefined
): CoreAddress | undefined => {
  if (target.kind !== "dispatch" || dispatcher === undefined) {
    return undefined;
  }
  const { script } = target;
  return {
    origin: `https://${hostname}`,
    fetch: async (input, init) =>
      await dispatcher.get(script).fetch(input, init),
  };
};
