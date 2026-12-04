import type { ProvisionErrorCode } from "@grasp-os/shared/deployer/hosting";

import { useAction } from "../use-action.ts";
import type { StartResult } from "./deployer-acts.ts";

/** What staff read when the admin refuses a change, or one is only part done, by its code. */
const refusals: Readonly<
  Record<ProvisionErrorCode | NonNullable<StartResult["refused"]>, string>
> = {
  domain_not_set:
    "The admin has no CLIENT_DOMAIN yet, so no client can get a hostname.",
  sign_in_app_missing:
    "The admin has no OAuth app for that IdP yet: set ENTRA_CLIENT_ID or GOOGLE_CLIENT_ID on it first.",
  client_exists: "A client with that id exists already: open its page.",
  already_running: "Its provisioning is running already.",
  not_provisioning: "It isn't being provisioned, so there's nothing to do.",
  links_not_cleared:
    "It's created and being set up, but the Stripe and Attio links an earlier organization with this web address had couldn't be cleared. Open it from Organizations and check its links on Details.",
};

/** A staff action on a client's provisioning (`useAction`), its refusals worded. */
export const useProvisionAction = () => useAction(refusals);
