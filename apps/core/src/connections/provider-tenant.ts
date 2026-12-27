import type { SignInConfig } from "@grasp-os/shared/deployment-config";

import { nativeTenants } from "./native-tool-classes.gen.ts";

/**
 * The organization's tenant at `provider`, from the sign-in config: its
 * own of the kind the provider's connector pins its sign-in to
 * (`nativeTenants`), its Entra tenant ID or its hosted domain; none for a
 * provider whose sign-in isn't pinned.
 */
export const tenantOf = (
  config: SignInConfig,
  provider: string
): string | undefined => {
  const tenants = {
    guid: config.entra?.tenantId,
    domain: config.google?.hostedDomain,
  };
  const kind = Object.hasOwn(nativeTenants, provider)
    ? nativeTenants[provider]
    : undefined;
  return kind === undefined ? undefined : tenants[kind];
};
