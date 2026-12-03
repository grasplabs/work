/**
 * The vars a placed client's core is uploaded with (src/hosting/operation.ts):
 * what the admin derives for it (src/deploy/core-config.ts) and the change
 * core records, checked as core would take them.
 */
import "@tanstack/react-start/server-only";
import type { PlatformChange } from "@grasp-os/shared/platform-change";

import { checkDeployedConfig } from "./core-config.ts";

/**
 * Client `clientId`'s core vars: its `derived` config and `change` as
 * `PLATFORM_CHANGE`, checked as `checkDeployedConfig` says.
 */
export const configuredCoreVars = (
  clientId: string,
  derived: Readonly<Record<string, unknown>>,
  change: PlatformChange
): Record<string, unknown> => {
  const vars = { ...derived, PLATFORM_CHANGE: change };
  // Never a SIGN_IN no admin can sign in with.
  checkDeployedConfig(clientId, vars);
  return vars;
};
