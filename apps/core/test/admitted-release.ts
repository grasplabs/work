import type { Identity } from "@grasp-os/shared/rpc";

import type { Release } from "../src/app-releases.ts";
import { admitCall } from "../src/call-admission.ts";
import type { AdmittedCall } from "../src/call-admission.ts";

/**
 * `by`'s call of the App `release` is of, admitted as a page's is
 * (call-admission.ts), for a test that runs a release it put together
 * itself: the store it names is the one its call opens, as the host's
 * binding of a sealed release would list it.
 */
export const admittedRelease = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "guest">,
  release: Release
): Promise<AdmittedCall> => ({
  ...(await admitCall(env, by, release.manifest.resourceId)),
  stores: release.store === null ? [] : [{ id: release.store.storeId }],
});
