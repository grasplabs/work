/**
 * How the deployer reaches a client's core for its own checks (the smoke
 * check and probe before the hostname is in the router's map, drift): its
 * script in the clients' dispatch namespace (`@grasp-os/shared/deployer/core-address`).
 */
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";

/** The dispatch namespace, as the admin uses it: one script's Worker by name. */
export interface ClientDispatcher {
  get: (script: string) => { fetch: typeof fetch };
}

/**
 * Where the core of `script` answers for `hostname`: through `dispatcher`.
 * Undefined with no dispatcher bound, which the caller reads as not
 * reachable, never as somewhere else.
 */
export const coreAddressOf = (
  script: string,
  hostname: string,
  dispatcher: ClientDispatcher | undefined
): CoreAddress | undefined => {
  if (dispatcher === undefined) {
    return undefined;
  }
  return {
    origin: `https://${hostname}`,
    fetch: async (input, init) =>
      await dispatcher.get(script).fetch(input, init),
  };
};
