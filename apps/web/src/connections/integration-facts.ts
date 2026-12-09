import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { useLingui } from "@lingui/react/macro";

import { canConnect } from "./connect-dialog.tsx";
import { descriptionOf } from "./descriptions.ts";
import type { Integration } from "./integrations.ts";

// What the Integrations pages say about one app, in the same words
// wherever they say it: what it is for, and why this person can't connect
// it.

/** What the app is for: in a sentence where there is one, else its kind. */
export const aboutOf = (integration: Integration): string | undefined =>
  descriptionOf(integration) ?? integration.categories[0];

/**
 * Why this person can't connect it, where they can't: an entry not
 * offered, one that needs the organization's own sign-in app, a toolkit
 * or a login app only admins connect, or a built-in waiting for the
 * client the company registers at its vendor.
 */
export const useWhyNoConnect = () => {
  const { t } = useLingui();
  return (integration: Integration, identity: Identity): string | undefined => {
    if (canConnect(integration, identity)) {
      return undefined;
    }
    if (integration.auth === "own") {
      return t`This service can't be connected yet: Grasp still has to set it up. Contact Grasp support.`;
    }
    // An app the catalog doesn't list can't be offered: its own notice says so.
    if (!integration.offered && integration.listed) {
      if (integration.connections.length === 0) {
        return isAdmin(identity.role)
          ? t`It isn't offered to your company yet: offer it before connecting it.`
          : t`It isn't offered to your company.`;
      }
      return t`It isn't offered any more, so no one can connect it again.`;
    }
    // One that waits for the client the company registers at its vendor
    // stays so however many it had before a release moved it.
    return integration.companyClient === "needed" ||
      ((integration.source === "composio" || integration.sharedOnly === true) &&
        integration.connections.length === 0)
      ? t`An admin connects this for everyone.`
      : undefined;
  };
};
