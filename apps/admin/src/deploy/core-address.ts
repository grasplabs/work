/**
 * How the deployer reaches a client's core for its own checks (the smoke
 * check and probe before the hostname is in the router's map, drift): its
 * script in the clients' dispatch namespace (src/core-address.ts).
 */
import "@tanstack/react-start/server-only";
import type { RouterTarget } from "@grasp-os/shared/router";

import type { CoreAddress } from "../core-address.ts";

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
