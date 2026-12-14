import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { canConnect } from "./connect-dialog.tsx";
import { descriptionOf } from "./descriptions.ts";
import type { Integration } from "./integrations.ts";

// What the Integrations pages say about one app, in the same words
// wherever they say it: what it is for, and why this person can't connect
// it.

/** Whether `integration` is listed in the catalog, not connected, and not offered to the organization. */
export const isNotOffered = (integration: Integration): boolean =>
  integration.connections.length === 0 &&
  integration.listed &&
  !integration.offered;

/** What a grayed-out, non-offered connector says on hover or focus. */
export const useNotOfferedTip = (identity: Pick<Identity, "role">): string => {
  const { t } = useLingui();
  return isAdmin(identity.role)
    ? t`Not offered in your organization yet. Open to enable it.`
    : t`Not offered in your organization. Ask an admin to enable it.`;
};

/** What the app is for: in a sentence where there is one, else its kind. */
export const aboutOf = (integration: Integration): string | undefined =>
  descriptionOf(integration) ?? integration.categories[0];

/**
 * What the app is for, always in a sentence, for its own page: its own
 * where it has one, else what Grasp does with an app of its kind. Read
 * when rendering, so it follows the page's language.
 */
export const sentenceOf = (integration: Integration): string => {
  const said = descriptionOf(integration)?.trim();
  if (said !== undefined && said !== "") {
    return said;
  }
  const app = integration.name;
  return integration.source === "connector"
    ? i18n._(
        msg`Use ${app} in Grasp through its connected tools. Grasp reads on its own and asks before making changes.`
      )
    : i18n._(
        msg`Use ${app} in Grasp to read data and take approved actions directly from chat.`
      );
};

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
