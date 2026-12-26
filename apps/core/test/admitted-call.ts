import type { Identity } from "@grasp-os/shared/rpc";

import { admitCall } from "../src/apps/functions/call-admission.ts";
import type { AdmittedCall } from "../src/apps/functions/call-admission.ts";
import type { Release } from "../src/apps/versions/releases.ts";

/**
 * `by`'s call of the App `release` is of, admitted as a page's is
 * (apps/functions/call-admission.ts), for a test that runs a release it put together
 * itself, or sealed without making it current: the admission is of that
 * release, and the store it names is the one its call opens, as the
 * host's binding of a current release would list it.
 */
export const admittedCallOf = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "guest">,
  release: Release
): Promise<AdmittedCall> => {
  const admitted = await admitCall(env, by, release.manifest.resourceId);
  return {
    ...admitted,
    app: { ...admitted.app, currentVersion: release.manifest.resourceVersion },
    storeListed: release.store !== null,
  };
};
