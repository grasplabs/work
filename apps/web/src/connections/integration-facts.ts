import { canConnect } from "@grasp-os/shared/connector-catalog";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { descriptionOf } from "./descriptions.ts";
import { groupLabel } from "./groups.ts";
import type { Integration } from "./integrations.ts";

// What the Integrations pages say about one app, in the same words
// wherever they say it: what it is for, and why this person can't connect
// it.

/**
 * Whether an admin turned `integration` off for the organization, so no one
 * can use it: never one the catalog doesn't list, whose accounts go on.
 */
export const isTurnedOff = (integration: Integration): boolean =>
  integration.listed && !integration.offered;

/** Whether `integration` is listed in the catalog, not connected, and not offered to the organization. */
export const isNotOffered = (integration: Integration): boolean =>
  integration.connections.length === 0 && isTurnedOff(integration);

/** What a grayed-out, non-offered connector says on hover or focus. */
export const useNotOfferedTip = (identity: Pick<Identity, "role">): string => {
  const { t } = useLingui();
  return isAdmin(identity.role)
    ? t`Not offered in your organization yet. Open to enable it.`
    : t`Not offered in your organization. Ask an admin to enable it.`;
};

/** The translated catalog category. Unclassified entries have no label. */
export const categoryOf = (integration: Integration): string | undefined =>
  integration.group === "Other"
    ? undefined
    : i18n._(groupLabel[integration.group]);

/** What the app is for, in a short tagline for list rows where there is one, else its kind. */
export const aboutOf = (integration: Integration): string | undefined =>
  descriptionOf(integration) ?? categoryOf(integration);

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
 * Why this person can't connect it, where no one can: an entry not
 * offered, which stops every use of the accounts connected to it too. That
 * an admin connects it, the page says itself (app-page.tsx).
 */
export const useWhyNoConnect = () => {
  const { t } = useLingui();
  return (integration: Integration, identity: Identity): string | undefined => {
    if (canConnect(integration, identity)) {
      return undefined;
    }
    // An app the catalog doesn't list can't be offered: its own notice says so.
    if (isTurnedOff(integration)) {
      if (integration.connections.length === 0) {
        return isAdmin(identity.role)
          ? t`It isn't offered to your company yet: offer it before connecting it.`
          : t`It isn't offered to your company.`;
      }
      return isAdmin(identity.role)
        ? t`This connector is turned off for your company, so no one can use it. Turn on Team access in its settings to use it again.`
        : t`This connector is turned off for your company, so no one can use it. An admin can turn it on again.`;
    }
    return undefined;
  };
};
